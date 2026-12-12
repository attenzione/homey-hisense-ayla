/**
 * Keep-alive registration loop.
 *
 * The AC only calls into us while it holds a valid `local_reg` record, so every
 * ~10 s we re-announce our IP, port and base path. Setting `notify: 1` makes it
 * poll for commands straight away instead of on its own schedule, which is what
 * turns a Homey button press into an immediate reaction.
 */

import type { ProtocolDevice } from './device.js';
import { request } from './http.js';
import { LAN_BASE_PATH } from './lan.js';
import { type Logger, silentLogger } from './logger.js';

/**
 * Errors that mean "this connection died", not "this unit is gone". The
 * modules routinely drop a socket mid-request; treating that as an outage
 * would tear down a perfectly good session.
 */
const TRANSIENT_ERRORS = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED']);

const KEEP_ALIVE_INTERVAL_MS = 10_000;
const MIN_INTERVAL_MS = 5_000;
const MAX_INTERVAL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 5_000;
/** Breather after a burst, to let the AC drain the queue. */
const DRAIN_PAUSE_MS = 100;

/**
 * The modules are single-threaded and reset incoming connections while they are
 * busy fetching commands or pushing datapoints — precisely when we are most
 * likely to be announcing. Back off and try again rather than tearing the
 * session down: a dropped registration costs a full key exchange.
 */
const RETRY_DELAYS_MS = [400, 1_200];

/**
 * Consecutive failed announcements before a unit counts as offline. At the
 * default cadence that is ~30 s of silence, matching the registration lifetime
 * the units report.
 */
const FAILURES_BEFORE_OFFLINE = 3;

/**
 * How long to wait before re-announcing to a unit that just refused us while a
 * command was waiting. The full keep-alive interval would strand the command
 * for ten seconds over a blip the unit recovers from in milliseconds.
 */
const RECOVERY_PAUSE_MS = 1_500;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/**
 * How often to refresh one unit's registration. The Ayla cloud reports a
 * `keep_alive` per device; refresh at a third of it so a single lost packet
 * cannot expire the record. Without that hint, fall back to a fixed 10 s.
 */
function intervalFor(keepAliveSeconds: number | undefined): number {
  if (!keepAliveSeconds || keepAliveSeconds <= 0) return KEEP_ALIVE_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, (keepAliveSeconds * 1000) / 3));
}

export interface NotifierOptions {
  port: number;
  /** Homey's address on the LAN the AC lives on. */
  localIp: string;
  logger?: Logger;
}

interface Registration {
  device: ProtocolDevice;
  lastAttempt: number;
  intervalMs: number;
  /** Consecutive failed announcements; reset by every success. */
  failures: number;
  /** The unit is holding a local_reg record, so refreshing it is enough. */
  registered: boolean;
}

export class Notifier {
  #port: number;

  #localIp: string;

  readonly #logger: Logger;

  readonly #registrations = new Map<ProtocolDevice, Registration>();

  #running = false;

  #wake: (() => void) | null = null;

  /** A notify() arrived while the loop was mid-announce; skip the next sleep. */
  #wakePending = false;

  /** An announcement failed with a command waiting; shorten the next sleep. */
  #retrySoon = false;

  #loop: Promise<void> | null = null;

  constructor({ port, localIp, logger = silentLogger }: NotifierOptions) {
    this.#port = port;
    this.#localIp = localIp;
    this.#logger = logger;
  }

  get localIp(): string {
    return this.#localIp;
  }

  get port(): number {
    return this.#port;
  }

  /** Re-target the announcements, e.g. after the port setting changed. */
  reconfigure({ port, localIp }: { port?: number; localIp?: string }): void {
    if (port !== undefined) this.#port = port;
    if (localIp !== undefined) this.#localIp = localIp;
    // Force an immediate re-registration with the new details.
    for (const registration of this.#registrations.values()) {
      registration.lastAttempt = 0;
      registration.registered = false;
      registration.device.available = false;
    }
    this.notify();
  }

  register(device: ProtocolDevice): void {
    if (this.#registrations.has(device)) return;
    this.#registrations.set(device, {
      device,
      lastAttempt: 0,
      intervalMs: intervalFor(device.config.keepAliveSeconds),
      failures: 0,
      registered: false,
    });
    this.notify();
  }

  unregister(device: ProtocolDevice): void {
    this.#registrations.delete(device);
  }

  /** Wake the loop early — call after queueing a command. */
  notify(): void {
    if (this.#wake) {
      this.#wake();
    } else {
      // The loop is mid-announce; make it come straight back round instead of
      // sitting out a full keep-alive interval with a command queued.
      this.#wakePending = true;
    }
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#loop = this.#run();
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.notify();
    await this.#loop?.catch(() => {});
    this.#loop = null;
  }

  async #run(): Promise<void> {
    while (this.#running) {
      this.#retrySoon = false;
      const results = await Promise.all(
        [...this.#registrations.values()].map((registration) => this.#announce(registration)),
      );
      const pending = Math.max(0, ...results);
      const nextTick = Math.min(
        KEEP_ALIVE_INTERVAL_MS,
        ...[...this.#registrations.values()].map((r) => r.intervalMs),
      );

      // A command is waiting on a unit that just refused us: come back quickly.
      // More than one command still queued: come straight back round.
      let delay = nextTick;
      if (this.#retrySoon) delay = RECOVERY_PAUSE_MS;
      else if (pending > 1) delay = DRAIN_PAUSE_MS;
      await this.#sleep(delay);
    }
  }

  #sleep(ms: number): Promise<void> {
    if (this.#wakePending) {
      this.#wakePending = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.#wake = null;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      // Homey unloads cleanly if pending timers do not hold the process.
      timer.unref?.();
      this.#wake = finish;
    });
  }

  /** @returns the device's queue depth, or 0 when nothing was sent. */
  async #announce(registration: Registration): Promise<number> {
    const { device } = registration;
    const queueSize = device.queueSize;
    const now = Date.now();
    const idle = queueSize === 0 || !device.available;
    if (idle && now - registration.lastAttempt < registration.intervalMs) return 0;

    // A device we have not reached yet needs a fresh registration (POST);
    // afterwards the record is refreshed in place (PUT).
    const method = registration.registered ? 'PUT' : 'POST';
    const url = `${device.baseUrl}/local_reg.json`;
    const body = {
      local_reg: {
        ip: this.#localIp,
        notify: queueSize > 0 ? 1 : 0,
        port: this.#port,
        uri: LAN_BASE_PATH,
      },
    };

    registration.lastAttempt = now;
    const send = () => request(url, {
      method,
      body,
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: {
        Accept: 'application/json',
        Connection: 'close',
        Host: device.ip,
      },
    });

    try {
      let response = null;
      // local_reg is idempotent, so a reset connection is worth retrying with a
      // little breathing room instead of surrendering the session.
      for (let attempt = 0;; attempt++) {
        try {
          response = await send();
          break;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code ?? '';
          if (!TRANSIENT_ERRORS.has(code) || attempt >= RETRY_DELAYS_MS.length) throw err;
          await sleep(RETRY_DELAYS_MS[attempt]!);
        }
      }
      if (response.status !== 202) {
        this.#logger.error(`local_reg to ${device.ip} failed: HTTP ${response.status} ${response.text}`);
        return this.#recordFailure(registration);
      }
    } catch (err) {
      this.#logger.log(`local_reg to ${device.ip} did not get through: ${(err as Error).message}`);
      return this.#recordFailure(registration);
    }

    registration.failures = 0;
    registration.registered = true;
    device.available = true;
    return queueSize;
  }

  /**
   * One lost announcement means nothing — the units drop connections while they
   * are busy. Only a run of them means the unit is really gone, and only then
   * is it worth dropping the registration (which costs a new key exchange).
   */
  #recordFailure(registration: Registration): number {
    registration.failures += 1;
    if (registration.device.queueSize > 0) this.#retrySoon = true;
    if (registration.failures < FAILURES_BEFORE_OFFLINE) return 0;
    if (registration.registered || registration.device.available) {
      this.#logger.error(
        `${registration.device.ip} missed ${registration.failures} announcements, treating it as offline.`,
      );
    }
    registration.registered = false;
    registration.device.available = false;
    return 0;
  }
}
