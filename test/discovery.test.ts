/**
 * Cloud discovery against a stubbed `https.request`, so no test reaches the
 * real Ayla servers while the URLs and TLS options are the ones really used.
 */

import { EventEmitter } from 'node:events';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { discover } from '#lib/discovery.js';

const CREDENTIALS = { app: 'hisense-eu', email: 'someone@example.com', password: 'secret' };

interface CloudDevice {
  dsn: string;
  product_name: string;
  lan_ip?: string | null;
  mac: string;
}

const unit = (name: string, ip?: string | null): CloudDevice => ({
  dsn: `DSN-${name}`,
  product_name: name,
  lan_ip: ip,
  mac: 'AA:BB:CC:DD:EE:FF',
});

let account: CloudDevice[] = [];
let calls: { url: URL; options: https.RequestOptions }[] = [];

function answer(path: string): unknown {
  if (path === '/users/sign_in.json') return { access_token: 'token' };
  if (path === '/apiv1/devices.json') return account.map((device) => ({ device }));
  return { lanip: { lanip_key: 'key', lanip_key_id: 1 } };
}

beforeEach(() => {
  account = [];
  calls = [];
  const stub = (url: URL, options: https.RequestOptions, done: (res: unknown) => void) => {
    calls.push({ url, options });
    const res = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
    return Object.assign(new EventEmitter(), {
      setTimeout: () => undefined,
      write: () => true,
      end: () => {
        done(res);
        res.end(JSON.stringify(answer(url.pathname)));
      },
    });
  };
  vi.spyOn(https, 'request').mockImplementation(stub as unknown as typeof https.request);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('cloud discovery', () => {
  test('every request goes over HTTPS with certificate verification left on', async () => {
    account = [unit('Bedroom', '192.168.1.50')];
    await discover(CREDENTIALS);

    expect(calls.map(({ url }) => url.pathname)).toStrictEqual([
      '/users/sign_in.json',
      '/apiv1/devices.json',
      '/apiv1/dsns/DSN-Bedroom/lan.json',
    ]);
    for (const { url, options } of calls) {
      expect(url.protocol).toBe('https:');
      for (const tls of [options, (options.agent as https.Agent).options]) {
        expect(tls.rejectUnauthorized ?? true, `${url.pathname} must verify the server`).toBe(true);
        expect(tls.checkServerIdentity).toBeUndefined();
      }
    }
  });

  test('a unit without a valid address is skipped and the others are still found', async () => {
    account = [
      unit('Never online', null),
      unit('No field'),
      unit('Odd', '1.2.3.4/path'),
      unit('Bedroom', '192.168.1.50'),
    ];
    const found = await discover(CREDENTIALS);
    expect(found.map(({ name, ip }) => [name, ip])).toStrictEqual([['Bedroom', '192.168.1.50']]);
  });

  test('the error names the units when none of them has a valid address', async () => {
    account = [unit('Bedroom', null), unit('Office', '')];
    await expect(discover(CREDENTIALS)).rejects.toMatchObject({
      code: 'no_ip',
      params: { name: 'Bedroom, Office' },
    });
  });

  test('a name filter that matches nothing is still reported as such', async () => {
    account = [unit('Bedroom', null)];
    await expect(discover(CREDENTIALS, { deviceFilter: 'Office' })).rejects.toMatchObject({
      code: 'no_filter_match',
    });
  });
});
