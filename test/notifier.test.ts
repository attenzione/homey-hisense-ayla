/**
 * Keep-alive resilience.
 *
 * Real air conditioners reset incoming connections while they are busy, and
 * they answer the odd announcement with an error. Neither means the unit is
 * gone — and reacting to it costs a re-registration plus a fresh key exchange,
 * which drops the session mid-command. These tests pin the tolerance.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, onTestFinished, test } from 'vitest';

import { ProtocolDevice } from '#lib/device.js';
import { Notifier } from '#lib/notifier.js';
import { waitFor } from './helpers.js';

interface FakeUnit {
  port: number;
  /** Requests answered so far, however they were answered. */
  served: number;
  /** Reset the connection instead of replying, this many more times. */
  resets: number;
  /** Answer HTTP 500 instead of 202, this many more times. */
  errors: number;
}

/** A stand-in air conditioner that shuts down when the current test finishes. */
async function fakeUnit(): Promise<FakeUnit> {
  const state = { served: 0, resets: 0, errors: 0 };
  const server = http.createServer((req, res) => {
    state.served += 1;
    if (state.resets > 0) {
      state.resets -= 1;
      req.socket.destroy();
      return;
    }
    if (state.errors > 0) {
      state.errors -= 1;
      res.writeHead(500);
      res.end('busy');
      return;
    }
    res.writeHead(202);
    res.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    get served() {
      return state.served;
    },
    set resets(n: number) {
      state.resets = n;
    },
    get resets() {
      return state.resets;
    },
    set errors(n: number) {
      state.errors = n;
    },
    get errors() {
      return state.errors;
    },
  };
}

function deviceFor(port: number): ProtocolDevice {
  return new ProtocolDevice({
    name: 'Fake',
    app: 'hisense-eu',
    model: 'Smart-1-110-eu',
    ip: '127.0.0.1',
    port,
    mac: 'aabbccddeeff',
    lanipKey: 'PkQaz9mn7pTsu9Rr',
    lanipKeyId: 4242,
    tempType: 'C',
  });
}

/** A running notifier, stopped before the fake unit it announces to closes. */
function notifierFor(): Notifier {
  const notifier = new Notifier({ port: 8123, localIp: '127.0.0.1' });
  onTestFinished(() => notifier.stop());
  return notifier;
}

/**
 * Keeps the loop spinning at its drain cadence: with more than one command
 * pending the notifier comes straight back round instead of sleeping.
 */
function keepBusy(device: ProtocolDevice): void {
  device.queueCommand('t_temp', 21);
  device.queueCommand('t_temp', 22);
  device.queueCommand('t_temp', 23);
}

describe('the keep-alive notifier', () => {
  test('a reset connection is retried rather than dropping the session', async () => {
    const unit = await fakeUnit();
    const device = deviceFor(unit.port);
    const notifier = notifierFor();
    const availability: boolean[] = [];
    device.on('availability', (value) => availability.push(value));

    unit.resets = 2; // survivable: the third attempt lands
    keepBusy(device);
    notifier.register(device);
    notifier.start();

    await waitFor(() => device.available, { message: 'the unit to come online', timeoutMs: 8_000 });
    expect(availability, 'the unit must never have been declared offline').toStrictEqual([true]);
    expect(unit.served, `expected the retries to reach the unit, saw ${unit.served}`)
      .toBeGreaterThanOrEqual(3);
  });

  test('an occasional bad reply does not take the unit offline', async () => {
    const unit = await fakeUnit();
    const device = deviceFor(unit.port);
    const notifier = notifierFor();

    keepBusy(device);
    notifier.register(device);
    notifier.start();

    await waitFor(() => device.available, { message: 'the unit to come online' });
    const availability: boolean[] = [];
    device.on('availability', (value) => availability.push(value));

    // Two failures in a row, then healthy again — below the offline threshold.
    const before = unit.served;
    unit.errors = 2;
    await waitFor(() => unit.errors === 0 && unit.served >= before + 3, {
      message: 'the unit to recover',
      timeoutMs: 8_000,
    });

    expect(availability, 'availability must not have flapped').toStrictEqual([]);
    expect(device.available).toBe(true);
  });

  test('a unit that stays silent is eventually declared offline', async () => {
    const unit = await fakeUnit();
    const device = deviceFor(unit.port);
    const notifier = notifierFor();

    keepBusy(device);
    notifier.register(device);
    notifier.start();

    await waitFor(() => device.available, { message: 'the unit to come online' });
    unit.errors = Number.MAX_SAFE_INTEGER;
    await waitFor(() => !device.available, {
      message: 'the unit to be declared offline',
      timeoutMs: 8_000,
    });
  });
});
