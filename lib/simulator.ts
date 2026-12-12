/**
 * A stand-in air conditioner.
 *
 * Speaks the other half of the Ayla LAN protocol: it accepts `local_reg`
 * registrations, initiates a key exchange against whatever endpoint was
 * announced, polls that endpoint for commands, applies them to an in-memory
 * property table and pushes datapoints back.
 *
 * This is what makes the app testable away from real hardware — test/e2e.test.ts
 * drives the whole stack through it, and a local CLI runs it as a standalone
 * process so `homey app run` can be pointed at 127.0.0.1.
 */

import http from 'node:http';
import * as control from './control-value.js';
import { type Envelope, LanCrypto, monotonicNsMod40, randomAlphanum } from './encryption.js';
import { Emitter } from './events.js';
import { request } from './http.js';
import { type Logger, silentLogger } from './logger.js';
import { familyForModel, type PropertyValue, SCHEMAS } from './properties.js';

export interface SimulatorOptions {
  lanipKey: string;
  lanipKeyId: number;
  /** Port for the unit's own `local_reg.json` endpoint (real units use 80). */
  port?: number;
  host?: string;
  model?: string;
  logger?: Logger;
  /** Milliseconds between command polls when the app has not nudged us. */
  pollIntervalMs?: number;
  /** Start with a packed control register, like the units that need one. */
  useControlValue?: boolean;
  /**
   * Key id claimed during the key exchange. Defaults to `lanipKeyId`; set a
   * different value to act like a unit whose LAN key was rotated by the cloud.
   */
  announceKeyId?: number;
}

interface SimulatorEvents extends Record<string, unknown[]> {
  registered: [{ ip: string; port: number; uri: string; notify: number }];
  keyExchange: [];
  keyExchangeRejected: [number];
  command: [unknown];
  property: [{ property: string; value: PropertyValue }];
}

interface CommandEnvelope {
  seq_no: number;
  data: {
    properties?: { property: { name: string; value: number | boolean } }[];
    cmds?: { cmd: { resource: string } }[];
  };
}

export class AirConditionerSimulator extends Emitter<SimulatorEvents> {
  readonly #options: Required<Omit<SimulatorOptions, 'logger' | 'useControlValue'>>;

  readonly #logger: Logger;

  readonly #properties = new Map<string, PropertyValue>();

  readonly #schema;

  #crypto: LanCrypto;

  #server: http.Server | null = null;

  #target: { ip: string; port: number; uri: string } | null = null;

  #poller: NodeJS.Timeout | null = null;

  #updateSeqNo = 0;

  #stopped = false;

  constructor(options: SimulatorOptions) {
    super();
    this.#options = {
      lanipKey: options.lanipKey,
      lanipKeyId: options.lanipKeyId,
      port: options.port ?? 0,
      host: options.host ?? '127.0.0.1',
      model: options.model ?? 'AEH-W4E1',
      pollIntervalMs: options.pollIntervalMs ?? 250,
      announceKeyId: options.announceKeyId ?? options.lanipKeyId,
    };
    this.#logger = options.logger ?? silentLogger;
    this.#schema = SCHEMAS[familyForModel(this.#options.model)];
    this.#crypto = new LanCrypto(options.lanipKey, options.lanipKeyId, 'device');

    for (const [name, field] of this.#schema.fields) {
      this.#properties.set(name, field.default);
    }
    if (options.useControlValue) {
      // A plausible powered-on, cooling, 22 °C register.
      let packed = control.update(0, {
        power: 'ON',
        workMode: 'COOL',
        fanSpeed: 'AUTO',
        temp: 22,
      });
      packed = control.clearChangeFlags(packed);
      this.#properties.set('t_control_value', packed);
    }
  }

  get port(): number {
    const address = this.#server?.address();
    return address && typeof address === 'object' ? address.port : this.#options.port;
  }

  get registered(): boolean {
    return this.#target !== null;
  }

  get(property: string): PropertyValue {
    return this.#properties.get(property) ?? null;
  }

  /** Change a value as if the physical remote had been used. */
  async set(property: string, value: PropertyValue): Promise<void> {
    this.#properties.set(property, value);
    this.emit('property', { property, value });
    await this.#pushDatapoint(property, value);
  }

  /**
   * Push a datapoint verbatim, optionally with an explicit sequence number —
   * for exercising the stale-update rule and firmware quirks like `f_votage`.
   */
  async push(name: string, value: PropertyValue, seqNo?: number): Promise<void> {
    await this.#pushDatapoint(name, value, seqNo);
  }

  async start(): Promise<void> {
    const server = http.createServer((req, res) => {
      this.#handle(req, res).catch((err: Error) => {
        this.#logger.error('simulator request failed:', err.message);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#options.port, this.#options.host, resolve);
    });
    this.#server = server;
    this.#logger.log(`Simulated AC listening on ${this.#options.host}:${this.port}`);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#poller) clearTimeout(this.#poller);
    this.#poller = null;
    const server = this.#server;
    this.#server = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  // --- the unit's own endpoint ---------------------------------------------

  async #handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/local_reg.json' || (req.method !== 'POST' && req.method !== 'PUT')) {
      res.writeHead(404);
      res.end();
      return;
    }

    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

    const { local_reg: registration } = JSON.parse(body) as {
      local_reg: { ip: string; port: number; uri: string; notify: number };
    };

    // Real units answer 202 Accepted and nothing else.
    res.writeHead(202);
    res.end();
    this.emit('registered', registration);

    const isNew = !this.#target
      || this.#target.ip !== registration.ip
      || this.#target.port !== registration.port;
    this.#target = { ip: registration.ip, port: registration.port, uri: registration.uri };

    if (isNew) {
      // The reply is already sent; from here on failures are just logged.
      this.#keyExchange()
        .then(() => this.#schedulePoll(0))
        .catch((err: Error) => this.#logger.error('key exchange failed:', err.message));
    } else if (registration.notify) {
      // notify:1 means "there is something queued for you".
      this.#schedulePoll(0);
    }
  }

  // --- the unit as a client -------------------------------------------------

  #url(path: string): string {
    const { ip, port, uri } = this.#target!;
    return `http://${ip}:${port}${uri}${path}`;
  }

  async #keyExchange(): Promise<void> {
    const random1 = randomAlphanum(16);
    const time1 = monotonicNsMod40();
    const response = await request<{ random_2: string; time_2: number }>(
      this.#url('/key_exchange.json'),
      {
        method: 'POST',
        body: {
          key_exchange: {
            ver: 1,
            proto: 1,
            key_id: this.#options.announceKeyId,
            random_1: random1,
            time_1: time1,
          },
        },
      },
    );
    if (response.status !== 200) {
      this.emit('keyExchangeRejected', response.status);
      throw new Error(`key exchange rejected: HTTP ${response.status} ${response.text}`);
    }
    const { random_2: random2, time_2: time2 } = response.json();
    this.#crypto = new LanCrypto(this.#options.lanipKey, this.#options.lanipKeyId, 'device');
    this.#crypto.establish({
      random1,
      time1,
      random2,
      time2,
    });
    this.#updateSeqNo = 0;
    this.emit('keyExchange');
    this.#logger.log('Key exchange complete');
  }

  #schedulePoll(delayMs: number): void {
    if (this.#stopped) return;
    if (this.#poller) clearTimeout(this.#poller);
    this.#poller = setTimeout(() => {
      this.#poll()
        .catch((err: Error) => this.#logger.error('poll failed:', err.message))
        .finally(() => this.#schedulePoll(this.#options.pollIntervalMs));
    }, delayMs);
    this.#poller.unref?.();
  }

  async #poll(): Promise<void> {
    if (!this.#target || !this.#crypto.established) return;
    const response = await request<Envelope>(this.#url('/commands.json'));
    if (response.status !== 200) return;

    const command = this.#crypto.decryptAndValidate<CommandEnvelope>(response.json());
    const data = command.data ?? {};
    if (!data.properties && !data.cmds) return;
    this.emit('command', data);

    for (const entry of data.properties ?? []) {
      const { name, value } = entry.property;
      this.#applyWrite(name, value);
    }
    for (const entry of data.cmds ?? []) {
      // "property.json?name=t_power" — the app asking us to report a value.
      const name = new URLSearchParams(entry.cmd.resource.split('?')[1] ?? '').get('name');
      if (name && this.#properties.has(name)) {
        await this.#pushDatapoint(name, this.#properties.get(name)!);
      }
    }
  }

  #applyWrite(name: string, raw: number | boolean): void {
    if (!this.#schema.has(name)) return;
    // Coerce to the property's own representation, as the firmware does: a
    // boolean-typed property arrives as true/false but an enum is stored
    // numerically.
    const value = this.#schema.parse(name, raw);
    this.#properties.set(name, value);
    this.emit('property', { property: name, value });

    // A real unit expands the packed register into the individual properties.
    if (name === 't_control_value' && typeof value === 'number') {
      for (const [field, property] of Object.entries(control.FIELD_TO_PROPERTY)) {
        if (!this.#schema.has(property)) continue;
        this.#properties.set(property, control.get(value, field as control.ControlField));
      }
    }
    // Echo the change back, which is how the app learns a command landed.
    void this.#pushDatapoint(name, this.#properties.get(name)!);
  }

  async #pushDatapoint(name: string, value: PropertyValue, seqNo?: number): Promise<void> {
    if (!this.#target || !this.#crypto.established) return;
    if (seqNo === undefined) {
      this.#updateSeqNo += 1;
      seqNo = this.#updateSeqNo;
    }
    const envelope = this.#crypto.encryptAndSign({
      seq_no: seqNo,
      data: { name, value: typeof value === 'boolean' ? Number(value) : value },
    });
    await request(this.#url('/property/datapoint.json'), { method: 'POST', body: envelope })
      .catch((err: Error) => this.#logger.error('datapoint push failed:', err.message));
  }
}
