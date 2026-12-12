/**
 * Runtime that every paired device shares: one HTTP endpoint, one keep-alive
 * loop, one periodic full-state refresh.
 *
 * The Homey app owns a single instance of this, and drivers add and remove
 * their devices as they load.
 */

import type { ProtocolDevice } from './device.js';
import { DEFAULT_PORT, LanServer, type LanServerOptions } from './lan.js';
import { type Logger, prefixed, silentLogger } from './logger.js';
import { Notifier } from './notifier.js';

/** How often to ask a unit to re-report everything it knows. */
export const DEFAULT_STATUS_INTERVAL_MS = 600_000;
/** Do not pile status polls on top of a queue that is not draining. */
const QUEUE_BACKPRESSURE = 10;
const BACKPRESSURE_RETRY_MS = 10_000;

export interface ControllerOptions {
  port?: number;
  localIp: string;
  logger?: Logger;
  statusIntervalMs?: number;
  host?: LanServerOptions['host'];
}

export class AylaController {
  readonly #logger: Logger;

  readonly #devices = new Set<ProtocolDevice>();

  readonly #unsubscribes = new Map<ProtocolDevice, () => void>();

  readonly #statusTimers = new Map<ProtocolDevice, NodeJS.Timeout>();

  #server: LanServer;

  #notifier: Notifier;

  #statusIntervalMs: number;

  #host: string;

  #started = false;

  constructor({
    port = DEFAULT_PORT,
    localIp,
    logger = silentLogger,
    statusIntervalMs = DEFAULT_STATUS_INTERVAL_MS,
    host = '0.0.0.0',
  }: ControllerOptions) {
    this.#logger = logger;
    this.#statusIntervalMs = statusIntervalMs;
    this.#host = host;
    this.#server = new LanServer({ port, host, logger: prefixed(logger, '[lan]') });
    this.#notifier = new Notifier({ port, localIp, logger: prefixed(logger, '[keepalive]') });
  }

  get port(): number {
    return this.#server.port;
  }

  /** The actually bound port; differs from `port` when 0 was requested. */
  get boundPort(): number | null {
    return this.#server.address;
  }

  get localIp(): string {
    return this.#notifier.localIp;
  }

  get listening(): boolean {
    return this.#server.listening;
  }

  get devices(): ProtocolDevice[] {
    return [...this.#devices];
  }

  async start(): Promise<void> {
    if (this.#started) return;
    await this.#server.start();
    this.#syncPort();
    this.#notifier.start();
    this.#started = true;
  }

  /**
   * Announce the port we actually bound. They differ when port 0 was requested,
   * which the tests rely on to run several instances side by side.
   */
  #syncPort(): void {
    const bound = this.#server.address;
    if (bound && bound !== this.#notifier.port) this.#notifier.reconfigure({ port: bound });
  }

  async stop(): Promise<void> {
    this.#started = false;
    for (const timer of this.#statusTimers.values()) clearTimeout(timer);
    this.#statusTimers.clear();
    await this.#notifier.stop();
    await this.#server.stop();
  }

  /**
   * Apply changed app settings. The port cannot be rebound in place, so the
   * endpoint is restarted and every unit re-registered.
   */
  async reconfigure({ port, localIp }: { port?: number; localIp?: string }): Promise<void> {
    const portChanged = port !== undefined && port !== this.#server.port;
    if (portChanged) {
      await this.#server.stop();
      this.#server = new LanServer({
        port,
        host: this.#host,
        logger: prefixed(this.#logger, '[lan]'),
      });
      for (const device of this.#devices) this.#server.register(device);
    }
    this.#notifier.reconfigure({ port, localIp });

    // When the initial start failed (typically a port clash), changing a
    // setting is how the user recovers — bring the whole endpoint up now.
    if (!this.#started) {
      await this.start();
      return;
    }
    if (portChanged) {
      await this.#server.start();
      this.#syncPort();
    }
  }

  add(device: ProtocolDevice): void {
    if (this.#devices.has(device)) return;
    this.#devices.add(device);
    this.#server.register(device);
    this.#notifier.register(device);
    // Any queued command should reach the unit now, not at the next keep-alive.
    this.#unsubscribes.set(device, device.on('queued', () => this.#notifier.notify()));
    this.#scheduleStatus(device, 0);
  }

  remove(device: ProtocolDevice): void {
    if (!this.#devices.delete(device)) return;
    this.#server.unregister(device);
    this.#notifier.unregister(device);
    this.#unsubscribes.get(device)?.();
    this.#unsubscribes.delete(device);
    const timer = this.#statusTimers.get(device);
    if (timer) clearTimeout(timer);
    this.#statusTimers.delete(device);
  }

  /** Re-register after an IP change, keeping the same device object. */
  reregister(device: ProtocolDevice): void {
    if (!this.#devices.has(device)) return;
    this.#server.register(device);
    device.available = false;
    this.#notifier.notify();
  }

  #scheduleStatus(device: ProtocolDevice, delayMs: number): void {
    const timer = setTimeout(() => {
      if (!this.#devices.has(device)) return;
      if (device.queueSize > QUEUE_BACKPRESSURE) {
        this.#scheduleStatus(device, BACKPRESSURE_RETRY_MS);
        return;
      }
      device.queueStatus();
      this.#scheduleStatus(device, this.#statusIntervalMs);
    }, delayMs);
    timer.unref?.();
    this.#statusTimers.set(device, timer);
  }
}
