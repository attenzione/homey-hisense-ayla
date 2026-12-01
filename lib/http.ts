/**
 * Small promise wrapper around node:http / node:https.
 *
 * Deliberately not `fetch`: the Ayla cloud presents certificates that fail
 * normal verification, and relaxing TLS per-request is not portable across the
 * Node versions Homey ships.
 */

import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import zlib from 'node:zlib';

export interface JsonRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  /** Serialised as JSON when present. */
  body?: unknown;
  timeoutMs?: number;
  /** Set false to accept the Ayla servers' certificates. */
  rejectUnauthorized?: boolean;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json(): T;
}

export class HttpError extends Error {
  readonly status: number;

  readonly body: string;

  constructor(status: number, url: string, body: string) {
    super(`HTTP ${status} for ${url}${body ? `: ${body.slice(0, 200)}` : ''}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export class TimeoutError extends Error {
  constructor(url: string, timeoutMs: number) {
    super(`Request to ${url} timed out after ${timeoutMs} ms.`);
    this.name = 'TimeoutError';
  }
}

const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Never pool sockets.
 *
 * Node 19 turned keep-alive on for the global agents, which does not survive
 * contact with the air conditioners: their embedded HTTP stack drops an idle
 * connection without telling us, so the next keep-alive picks a dead socket out
 * of the pool and fails with ECONNRESET. That marks the unit offline and forces
 * a needless re-registration and key exchange every few seconds. One socket per
 * request costs nothing at this volume.
 */
const AGENTS = {
  'http:': new http.Agent({ keepAlive: false }),
  'https:': new https.Agent({ keepAlive: false }),
} as const;

export function request<T = unknown>(
  url: string,
  options: JsonRequestOptions = {},
): Promise<HttpResponse<T>> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    rejectUnauthorized = true,
  } = options;

  const target = new URL(url);
  const isTls = target.protocol === 'https:';
  const transport = isTls ? https : http;
  const agent = AGENTS[isTls ? 'https:' : 'http:'];
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');

  return new Promise<HttpResponse<T>>((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method,
        agent,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
          ...headers,
        },
        rejectUnauthorized,
      },
      (res) => {
        // The Ayla requests advertise gzip support, so honour a compressed reply.
        const encoding = res.headers['content-encoding'];
        const stream = encoding === 'gzip' || encoding === 'deflate'
          ? res.pipe(encoding === 'gzip' ? zlib.createGunzip() : zlib.createInflate())
          : res;
        stream.on('error', reject);
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: () => JSON.parse(text) as T,
          });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new TimeoutError(url, timeoutMs));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Like {@link request}, but throws unless the status is in `expect`. */
export async function requestJson<T = unknown>(
  url: string,
  options: JsonRequestOptions & { expect?: number[] } = {},
): Promise<T> {
  const { expect = [200], ...rest } = options;
  const response = await request<T>(url, rest);
  if (!expect.includes(response.status)) {
    throw new HttpError(response.status, url, response.text);
  }
  return response.json();
}
