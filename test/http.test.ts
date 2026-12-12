/**
 * The promise wrapper around node:http, against a local stub of the Ayla cloud.
 *
 * The Ayla discovery requests advertise `Accept-Encoding: gzip`, so the client
 * must transparently decompress — a path that only ever runs against the real
 * cloud, which makes this stub the one place it is exercised.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { describe, expect, onTestFinished, test } from 'vitest';

import { HttpError, request, requestJson, TimeoutError } from '#lib/http.js';

/** Starts a throwaway server that shuts down when the current test finishes. */
async function stub(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('the HTTP client', () => {
  test('a gzip-encoded reply is decompressed transparently', async () => {
    const payload = { devices: [{ device: { dsn: 'AC000W000000001', lan_ip: '10.0.0.9' } }] };
    const url = await stub((req, res) => {
      const body = zlib.gzipSync(JSON.stringify(payload));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      res.end(body);
    });

    const result = await requestJson<typeof payload>(url, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    expect(result).toStrictEqual(payload);
  });

  test('a plain reply still works and errors carry status and body', async () => {
    const url = await stub((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(401);
      res.end('{"error":"Unauthorized"}');
    });

    await expect(requestJson(`${url}/ok`)).resolves.toStrictEqual({ ok: true });
    await expect(requestJson(`${url}/nope`)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HttpError
        && error.status === 401
        && error.body.includes('Unauthorized'),
      'an HttpError carrying both the status and the body',
    );
  });

  test('sockets are never pooled, so a device that drops idle connections still works', async () => {
    // Exactly what the air conditioners do: answer, then destroy the connection
    // shortly after. With Node's keep-alive global agent the *next* request would
    // reuse the dead socket and fail with ECONNRESET.
    let served = 0;
    const url = await stub((req, res) => {
      served += 1;
      res.writeHead(202);
      res.end();
      setTimeout(() => req.socket.destroy(), 5);
    });

    for (let i = 0; i < 4; i++) {
      const response = await request(url, { method: 'POST', body: { local_reg: {} } });
      expect(response.status, `request ${i + 1} must not hit a dead socket`).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(served).toBe(4);
  });

  test('a hanging server times out with a clear error', async () => {
    const url = await stub(() => {/* never respond */});
    await expect(requestJson(url, { timeoutMs: 100 })).rejects.toThrow(TimeoutError);
  });
});
