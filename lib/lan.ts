/**
 * The LAN endpoint the air conditioners call into.
 *
 * The protocol inverts the usual roles: we announce ourselves to the unit (see
 * notifier.ts) and it then connects to *us* to exchange keys, collect queued
 * commands and push property updates. One server is shared by every paired
 * device; requests are attributed by source IP.
 */

import http from 'node:http';
import type { ProtocolDevice } from './device.js';
import { type Envelope, type KeyExchange, KeyIdReplacedError } from './encryption.js';
import { type Logger, silentLogger } from './logger.js';

export const LAN_BASE_PATH = '/local_lan';
export const DEFAULT_PORT = 8123;

interface DatapointUpdate {
  seq_no: number;
  data?: { name: string; value: unknown } | null;
}

interface Reply {
  status: number;
  body?: unknown;
}

type Handler = (device: ProtocolDevice, body: string, logger: Logger) => Reply | Promise<Reply>;

const OK: Reply = { status: 200 };
const NOT_FOUND: Reply = { status: 404, body: { error: 'Not found' } };

export interface LanServerOptions {
  port?: number;
  host?: string;
  logger?: Logger;
}

export class PortInUseError extends Error {
  constructor(port: number) {
    super(`Port ${port} is already in use. Change the app's callback port setting.`);
    this.name = 'PortInUseError';
  }
}

export class LanServer {
  readonly port: number;

  readonly host: string;

  readonly #logger: Logger;

  readonly #devices = new Map<string, ProtocolDevice>();

  #server: http.Server | null = null;

  constructor({ port = DEFAULT_PORT, host = '0.0.0.0', logger = silentLogger }: LanServerOptions = {}) {
    this.port = port;
    this.host = host;
    this.#logger = logger;
  }

  get listening(): boolean {
    return this.#server?.listening ?? false;
  }

  get deviceIps(): string[] {
    return [...this.#devices.keys()];
  }

  /** Actual bound port, which differs from `port` when 0 was requested. */
  get address(): number | null {
    const address = this.#server?.address();
    return address && typeof address === 'object' ? address.port : null;
  }

  register(device: ProtocolDevice): void {
    this.#devices.set(device.ip, device);
  }

  unregister(device: ProtocolDevice): void {
    if (this.#devices.get(device.ip) === device) this.#devices.delete(device.ip);
  }

  async start(): Promise<void> {
    if (this.#server) return;
    const server = http.createServer((req, res) => {
      this.#handle(req, res).catch((err: Error) => {
        this.#logger.error('Unhandled request error:', err.message);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        reject(err.code === 'EADDRINUSE' ? new PortInUseError(this.port) : err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.port, this.host);
    });

    server.on('error', (err) => this.#logger.error('Server error:', err.message));
    this.#server = server;
    this.#logger.log(`Listening on ${this.host}:${this.address}${LAN_BASE_PATH}`);
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (!server) return;
    this.#server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    this.#logger.log('Stopped');
  }

  // --- request plumbing -----------------------------------------------------

  async #handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = normalisePath(req.url ?? '/');
    const route = ROUTES[path];
    const ip = normaliseIp(req.socket.remoteAddress);
    const device = ip ? this.#devices.get(ip) : undefined;

    if (!route) {
      send(res, NOT_FOUND);
      return;
    }

    const handler = route[req.method ?? 'GET'];

    // Browser probes: explain rather than 404, so users can sanity-check
    // reachability from a laptop. The AC always arrives from a known IP.
    if (!handler || !device) {
      if (req.method === 'GET' && !device) {
        send(res, { status: 200, body: endpointInfo(path, Object.keys(route), ip) });
        return;
      }
      if (!device) {
        this.#logger.error(`Request from unknown source ${ip} to ${path}`);
        send(res, { status: 404, body: { error: `No configured device matches source ${ip}.` } });
        return;
      }
      send(res, { status: 405, body: { error: `Method ${req.method} not allowed on ${path}.` } });
      return;
    }

    const body = await readBody(req);
    device.available = true;

    try {
      send(res, await handler(device, body, this.#logger));
    } catch (err) {
      if (err instanceof KeyIdReplacedError) {
        this.#logger.error(err.message);
        send(res, { status: 404, body: { error: err.message } });
        return;
      }
      this.#logger.error(`Failed to handle ${path}:`, (err as Error).message);
      send(res, { status: 400, body: { error: (err as Error).message } });
    }
  }
}

// --- handlers ---------------------------------------------------------------

/**
 * The AC opens a session. We answer with our random + timestamp; both sides
 * derive the same sign/crypto keys from them plus the shared lanip_key.
 */
const keyExchange: Handler = (device, body) => {
  const data = JSON.parse(body) as { key_exchange?: KeyExchange };
  const key = data.key_exchange;
  if (key?.ver !== 1 || key.proto !== 1 || key.sec) {
    return { status: 400, body: { error: `Invalid key exchange: ${body}` } };
  }
  return { status: 200, body: device.updateKey(key) };
};

/** The AC polls for work. Always answer, with an empty payload when idle. */
const commands: Handler = (device) => ({
  status: 200,
  body: device.encrypt({
    seq_no: device.nextCommandSeqNo(),
    data: device.takeCommand(),
  }),
});

/**
 * The AC pushes one property value. Only decrypt/signature failures may answer
 * 400; whatever goes wrong *after* a valid envelope (unknown enum values from
 * newer firmware, unexpected shapes) is logged and answered 200 — real units are
 * known to emit undocumented values, and refusing them kills the session.
 */
const datapoint: Handler = (device, body, logger) => {
  const envelope = JSON.parse(body) as Envelope;
  const update = device.decrypt<DatapointUpdate>(envelope);
  try {
    if (!device.isUpdateValid(update.seq_no)) return OK;
    if (!update.data) return OK;
    device.applyDatapoint(update.data.name, update.data.value);
  } catch (err) {
    logger.error(`Ignoring datapoint ${JSON.stringify(update.data)}:`, (err as Error).message);
  }
  return OK;
};

type MethodMap = Partial<Record<string, Handler>>;

const PROTOCOL_ROUTES: Record<string, MethodMap> = {
  '/key_exchange.json': { POST: keyExchange },
  '/commands.json': { GET: commands },
  '/property/datapoint.json': { POST: datapoint },
  '/property/datapoint/ack.json': { POST: datapoint },
  '/node/property/datapoint.json': { POST: datapoint },
  '/node/property/datapoint/ack.json': { POST: datapoint },
};

const ROUTES: Record<string, MethodMap> = {};

for (const [path, methods] of Object.entries(PROTOCOL_ROUTES)) {
  ROUTES[`${LAN_BASE_PATH}${path}`] = methods;
  // The units are registered against /local_lan, but keep the bare paths as an
  // alias so manual checks against the documented URLs work too.
  ROUTES[path] = methods;
}

// --- helpers ----------------------------------------------------------------

function normalisePath(url: string): string {
  const path = url.split('?')[0] ?? '/';
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

/** `::ffff:192.168.1.5` -> `192.168.1.5`. */
export function normaliseIp(address: string | undefined): string | null {
  if (!address) return null;
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, reply: Reply): void {
  if (reply.body === undefined) {
    res.writeHead(reply.status);
    res.end();
    return;
  }
  const payload = Buffer.from(JSON.stringify(reply.body), 'utf8');
  res.writeHead(reply.status, {
    'Content-Type': 'application/json',
    'Content-Length': String(payload.length),
  });
  res.end(payload);
}

function endpointInfo(path: string, methods: string[], ip: string | null): unknown {
  return {
    ok: true,
    endpoint: path,
    protocol_methods: methods,
    your_ip: ip,
    message: 'This Hisense/Ayla LAN endpoint is live. Air conditioners reach it with the listed '
      + 'method and an encrypted Ayla payload; this reply is only a reachability hint. Your IP is '
      + 'not a configured device, which is why you are seeing this instead of protocol data.',
  };
}
