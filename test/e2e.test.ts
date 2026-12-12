/**
 * End-to-end protocol test against the simulated air conditioner.
 *
 * Everything below the Homey SDK runs for real here: a live HTTP endpoint, the
 * keep-alive loop, key exchange, the chained cipher, the command queue and the
 * datapoint push path. Only the AC itself is fake.
 */

import { describe, expect, onTestFinished, test } from 'vitest';

import * as control from '#lib/control-value.js';
import { AylaController } from '#lib/controller.js';
import { type DeviceConfig, ProtocolDevice } from '#lib/device.js';
import { PortInUseError } from '#lib/lan.js';
import { AcWorkMode, Dimmer, EightHeat, FanSpeed, FglOperationMode, Power } from '#lib/properties.js';
import { AirConditionerSimulator } from '#lib/simulator.js';
import { waitFor } from './helpers.js';

const LANIP_KEY = 'PkQaz9mn7pTsu9Rr';
const LANIP_KEY_ID = 4242;

interface Harness {
  controller: AylaController;
  device: ProtocolDevice;
  ac: AirConditionerSimulator;
}

/**
 * A simulated unit and a running controller, both torn down when the current
 * test finishes — including the tests that stop and restart the controller.
 */
async function harness(options: {
  useControlValue?: boolean;
  model?: string;
  announceKeyId?: number;
} = {}): Promise<Harness> {
  const ac = new AirConditionerSimulator({
    lanipKey: LANIP_KEY,
    lanipKeyId: LANIP_KEY_ID,
    host: '127.0.0.1',
    pollIntervalMs: 25,
    useControlValue: options.useControlValue,
    model: options.model,
    announceKeyId: options.announceKeyId,
  });
  await ac.start();

  const config: DeviceConfig = {
    name: 'Test AC',
    app: 'hisense-eu',
    model: options.model ?? 'AEH-W4E1',
    ip: '127.0.0.1',
    // The simulator listens on an ephemeral port; real modules use 80.
    port: ac.port,
    mac: 'aabbccddeeff',
    lanipKey: LANIP_KEY,
    lanipKeyId: LANIP_KEY_ID,
    tempType: 'C',
  };
  const device = new ProtocolDevice(config);

  const controller = new AylaController({
    port: 0,
    localIp: '127.0.0.1',
    host: '127.0.0.1',
    // Never fire the background refresh during a test.
    statusIntervalMs: 60_000,
  });
  await controller.start();
  controller.add(device);

  onTestFinished(async () => {
    controller.remove(device);
    await controller.stop();
    await ac.stop();
  });

  return { controller, device, ac };
}

describe('the protocol against a simulated unit', () => {
  test('the unit registers, exchanges keys and becomes available', async () => {
    const h = await harness();
    await waitFor(() => h.device.available, { message: 'the device to come online' });
    await waitFor(() => h.ac.registered, { message: 'the AC to hold a registration' });
    // The 202 answer to local_reg already marks the device available; the unit
    // starts its key exchange only after sending it, so wait for that too.
    await waitFor(() => h.device.crypto.established, { message: 'the key exchange to complete' });
  });

  test('a queued command reaches the unit and the echo updates our state', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });

    h.device.queueCommand('t_power', 'OFF');
    await waitFor(() => h.ac.get('t_power') === Power.of('OFF'), { message: 'the AC to power off' });
    await waitFor(() => h.device.get('t_power') === Power.of('OFF'), { message: 'our state to catch up' });

    h.device.queueCommand('t_temp', 22);
    await waitFor(() => h.ac.get('t_temp') === 22, { message: 'the target temperature' });
  });

  test('selecting a work mode also powers the unit on', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    h.device.queueCommand('t_power', 'OFF');
    await waitFor(() => h.ac.get('t_power') === Power.of('OFF'), { message: 'power off' });

    h.device.queueCommand('t_work_mode', 'COOL');
    await waitFor(
      () => h.ac.get('t_power') === Power.of('ON') && h.ac.get('t_work_mode') === AcWorkMode.of('COOL'),
      { message: 'the coupled power-on plus mode change' },
    );
  });

  test('turning the mode off is sent as a power command', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    const seen: string[] = [];
    h.ac.on('property', ({ property }) => seen.push(property));

    h.device.queueCommand('t_work_mode', 'OFF');
    await waitFor(() => h.ac.get('t_power') === Power.of('OFF'), { message: 'power off' });
    expect(seen, 't_work_mode should not be written for "off"').not.toContain('t_work_mode');
  });

  test('a change made on the unit is pushed to us', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });

    await h.ac.set('f_temp_in', 23.5);
    await waitFor(() => h.device.get('f_temp_in') === 23.5, { message: 'the reported room temperature' });

    await h.ac.set('t_fan_speed', FanSpeed.of('HIGH'));
    await waitFor(
      () => h.device.get('t_fan_speed') === FanSpeed.of('HIGH'),
      { message: 'the fan speed' },
    );
  });

  test('a status poll refreshes every property', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    await h.ac.set('f_humidity', 61);
    // Wipe our copy so only a real refresh can restore it.
    h.device.updateProperty('f_humidity', 0);

    h.device.queueStatus();
    await waitFor(() => h.device.get('f_humidity') === 61, {
      message: 'the status refresh',
      timeoutMs: 10_000,
    });
  });

  test('units driven by the packed register are controlled through it', async () => {
    const h = await harness({ useControlValue: true });
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    // Learn the register before commanding anything.
    h.device.queueStatus();
    await waitFor(() => h.device.usesControlValue, {
      message: 'the control register to be reported',
      timeoutMs: 10_000,
    });

    h.device.queueCommand('t_work_mode', 'HEAT');
    await waitFor(
      () => {
        const packed = h.ac.get('t_control_value');
        return typeof packed === 'number' && control.get(packed, 'workMode') === AcWorkMode.of('HEAT');
      },
      { message: 'the register to carry the new mode' },
    );

    const packed = h.ac.get('t_control_value') as number;
    expect(control.get(packed, 'power'), 'mode change must keep the unit on').toBe(Power.of('ON'));
    // The individual property mirrors the register on the unit side.
    expect(h.ac.get('t_work_mode')).toBe(AcWorkMode.of('HEAT'));
  });

  test('turning the mode off works through the packed register too', async () => {
    const h = await harness({ useControlValue: true });
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    h.device.queueStatus();
    await waitFor(() => h.device.usesControlValue, {
      message: 'the control register to be reported',
      timeoutMs: 10_000,
    });

    h.device.queueCommand('t_work_mode', 'OFF');
    await waitFor(
      () => {
        const packed = h.ac.get('t_control_value');
        return typeof packed === 'number' && control.get(packed, 'power') === Power.of('OFF');
      },
      { message: 'the register to carry power off' },
    );
  });

  test('register-driven units still accept settings the register cannot hold', async () => {
    // Real hardware (Smart-1-110-eu / AEH-W4E1) is register-driven, and neither
    // the display nor the 8 °C mode has a slot there. Those must fall back to a
    // plain property write instead of failing.
    const h = await harness({ useControlValue: true });
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    h.device.queueStatus();
    await waitFor(() => h.device.usesControlValue, {
      message: 'the control register to be reported',
      timeoutMs: 10_000,
    });

    // Dimmer is inverted on the wire: ON is 0.
    h.device.queueCommand('t_backlight', 'ON');
    await waitFor(() => h.ac.get('t_backlight') === Dimmer.of('ON'), { message: 'the display command' });

    h.device.queueCommand('t_temp_eight', 'ON');
    await waitFor(() => h.ac.get('t_temp_eight') === EightHeat.of('ON'), { message: 'the 8 °C command' });
  });

  test('a Fujitsu unit is controlled through its own properties', async () => {
    const h = await harness({ model: 'AP-WC2E' });
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    expect(h.device.family).toBe('fgl');

    h.device.queueCommand('operation_mode', 'COOL');
    await waitFor(
      () => h.ac.get('operation_mode') === FglOperationMode.of('COOL'),
      { message: 'the Fujitsu mode change' },
    );

    // FGL temperatures travel as tenths of a degree with 0.5° precision.
    h.device.queueCommand('adjust_temperature', 22.5);
    await waitFor(() => h.ac.get('adjust_temperature') === 225, { message: 'the wire temperature' });
    await waitFor(() => h.device.get('adjust_temperature') === 22.5, { message: 'the echoed temperature' });
  });

  test('a rotated LAN key id is rejected so repair can kick in', async () => {
    const h = await harness({ announceKeyId: LANIP_KEY_ID + 1 });
    let rejectedWith = 0;
    h.ac.on('keyExchangeRejected', (status) => {
      rejectedWith = status;
    });
    await waitFor(() => rejectedWith !== 0, { message: 'the key exchange to be rejected' });
    // 404 is the protocol's "re-run discovery" signal.
    expect(rejectedWith).toBe(404);
    expect(h.device.crypto.established).toBe(false);
  });

  test('stale datapoints are ignored, but a zeroed counter is accepted', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });

    await h.ac.push('f_temp_in', 25, 10);
    await waitFor(() => h.device.get('f_temp_in') === 25, { message: 'the fresh datapoint' });

    // An older sequence number must not roll our state back...
    await h.ac.push('f_temp_in', 30, 3);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.device.get('f_temp_in'), 'a stale datapoint must be dropped').toBe(25);

    // ...but seq 0 always wins: units zero their counter now and then.
    await h.ac.push('f_temp_in', 21, 0);
    await waitFor(() => h.device.get('f_temp_in') === 21, { message: 'the zero-sequence datapoint' });
  });

  test("the firmware's f_votage typo is mapped to f_voltage", async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });
    await h.ac.push('f_votage', 231);
    await waitFor(() => h.device.get('f_voltage') === 231, { message: 'the corrected property' });
  });

  test('an unknown enum value from newer firmware is tolerated', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'key exchange' });

    // 3 is not a member of FanSpeed; the endpoint must answer 200 and carry on.
    await h.ac.push('t_fan_speed', 3);
    await h.ac.push('f_temp_in', 24);
    await waitFor(() => h.device.get('f_temp_in') === 24, { message: 'the session to stay usable' });
  });

  test('a clashing port fails clearly and recovers through reconfigure', async () => {
    const blocker = new AylaController({ port: 0, localIp: '127.0.0.1', host: '127.0.0.1' });
    onTestFinished(() => blocker.stop());
    await blocker.start();
    const blockedPort = blocker.boundPort!;

    const controller = new AylaController({ port: blockedPort, localIp: '127.0.0.1', host: '127.0.0.1' });
    onTestFinished(() => controller.stop());

    await expect(controller.start()).rejects.toThrow(PortInUseError);
    expect(controller.listening).toBe(false);

    // Changing the app's port setting must bring the endpoint up from scratch.
    await controller.reconfigure({ port: 0 });
    expect(controller.listening).toBe(true);
  });

  test('the unit re-keys cleanly after the app restarts', async () => {
    const h = await harness();
    await waitFor(() => h.device.crypto.established, { message: 'the first key exchange' });
    let exchanges = 0;
    h.ac.on('keyExchange', () => {
      exchanges += 1;
    });

    // Simulate `homey app run` restarting: same device, fresh endpoint.
    h.controller.remove(h.device);
    await h.controller.stop();
    await h.controller.start();
    h.controller.add(h.device);

    await waitFor(() => exchanges >= 1, { message: 'a fresh key exchange', timeoutMs: 5_000 });
    h.device.queueCommand('t_temp', 19);
    await waitFor(() => h.ac.get('t_temp') === 19, { message: 'commands to work again' });
  });
});
