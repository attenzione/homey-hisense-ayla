/**
 * Cross-checks this implementation against known-good protocol vectors.
 *
 * test/fixtures/wire-vectors.json holds outputs captured from a working
 * implementation of the same protocol. If any assertion here fails, the two
 * disagree about bytes on the wire — the single most valuable signal in this
 * project, because a real air conditioner silently ignores anything it cannot
 * verify.
 */

import { appCredentials } from '#lib/app-registry.js';
import * as control from '#lib/control-value.js';
import { ProtocolDevice } from '#lib/device.js';
import { Encryption, LanCrypto, pad, unpad } from '#lib/encryption.js';
import { familyForModel, SCHEMAS } from '#lib/properties.js';
import { describe, expect, test } from 'vitest';
import { fixture } from './helpers.js';

interface Vectors {
  buildKey: { lanipKey: string; msg: string; signKey: string; cryptoKey: string; ivSeed: string }[];
  pad: { input: string; padded: string; unpadded: string }[];
  sessions: {
    lanipKey: string;
    keyId: number;
    random1: string;
    time1: number;
    random2: string;
    time2: number;
    app: { signKey: string; cryptoKey: string; ivSeed: string };
    dev: { signKey: string; cryptoKey: string; ivSeed: string };
    appMessages: { plaintext: string; enc: string; sign: string }[];
    devMessages: { plaintext: string; enc: string; sign: string }[];
  }[];
  controlValue: {
    control: number;
    cleared: number;
    get: Record<string, number | null>;
    set: Record<string, number>;
  }[];
  appCredentials: Record<string, {
    appId: string;
    appSecret: string;
    region: string;
    userServer: string;
    devicesServer: string;
    tempType: 'C' | 'F';
  }>;
  properties: {
    families: Record<string, string>;
    baseTypes: Record<string, string>;
    readOnly: Record<string, boolean>;
    quantize: { schema: string; property: string; input: number; expected: number }[];
    toWire: { schema: string; property: string; input: number; expected: number }[];
    parse: { schema: string; property: string; input: number; expected: number }[];
  };
  commands: { property: string; value: string | number; command: unknown }[];
  queueCommands: {
    label: string;
    control: number | null;
    property: string;
    value: string | number | boolean;
    commands: unknown[];
    raises: boolean;
  }[];
}

const vectors = fixture<Vectors>('wire-vectors.json');

const b64 = (s: string) => Buffer.from(s, 'base64');

/** The unit the command vectors were captured against. */
const vectorDevice = () => new ProtocolDevice({
  name: 'Test',
  app: 'hisense-eu',
  model: 'AEH-W4E1',
  ip: '10.0.0.5',
  mac: 'aabbccddeeff',
  lanipKey: 'PkQaz9mn7pTsu9Rr',
  lanipKeyId: 1234,
  tempType: 'C',
});

describe('parity with the captured wire vectors', () => {
  test('build_key derives identical sign/crypto/iv material', () => {
    for (const vector of vectors.buildKey) {
      const encryption = new Encryption(
        Buffer.from(vector.lanipKey, 'utf8'),
        b64(vector.msg),
        'encrypt',
      );
      expect(encryption.signKey.toString('hex'), `signKey for ${vector.lanipKey}`).toBe(vector.signKey);
      expect(encryption.cryptoKey.toString('hex')).toBe(vector.cryptoKey);
      expect(encryption.ivSeed.toString('hex')).toBe(vector.ivSeed);
      expect(encryption.ivSeed.length).toBe(16);
    }
  });

  test('zero padding matches, and is not PKCS#7', () => {
    for (const vector of vectors.pad) {
      const input = b64(vector.input);
      expect(pad(input).toString('base64')).toBe(vector.padded);
      expect(unpad(pad(input)).toString('base64')).toBe(vector.unpadded);
    }
    // A block-aligned payload must not grow.
    const aligned = Buffer.alloc(32, 0x41);
    expect(pad(aligned).length).toBe(32);
  });

  test('session keys match for both directions', () => {
    for (const session of vectors.sessions) {
      const app = new LanCrypto(session.lanipKey, session.keyId, 'app');
      app.establish(session);
      expect(app.outbound.signKey.toString('hex')).toBe(session.app.signKey);
      expect(app.outbound.cryptoKey.toString('hex')).toBe(session.app.cryptoKey);
      expect(app.outbound.ivSeed.toString('hex')).toBe(session.app.ivSeed);
      expect(app.inbound.signKey.toString('hex')).toBe(session.dev.signKey);
      expect(app.inbound.cryptoKey.toString('hex')).toBe(session.dev.cryptoKey);

      // The device role uses the same material the other way round.
      const device = new LanCrypto(session.lanipKey, session.keyId, 'device');
      device.establish(session);
      expect(device.outbound.signKey.toString('hex')).toBe(session.dev.signKey);
      expect(device.inbound.signKey.toString('hex')).toBe(session.app.signKey);
    }
  });

  test('the CBC stream stays in step across a whole session', () => {
    for (const session of vectors.sessions) {
      const app = new LanCrypto(session.lanipKey, session.keyId, 'app');
      app.establish(session);
      // Each message must reproduce byte for byte *in order*: the cipher chains,
      // so getting message three right proves messages one and two were too.
      for (const message of session.appMessages) {
        const text = Buffer.from(message.plaintext, 'utf8');
        const enc = app.outbound.update(pad(text)).toString('base64');
        const sign = app.outbound.sign(text).toString('base64');
        expect(enc, `ciphertext for ${message.plaintext}`).toBe(message.enc);
        expect(sign, `signature for ${message.plaintext}`).toBe(message.sign);
      }
    }
  });

  test('decryption follows the same chained stream', () => {
    for (const session of vectors.sessions) {
      const app = new LanCrypto(session.lanipKey, session.keyId, 'app');
      app.establish(session);
      for (const message of session.devMessages) {
        const decoded = app.decryptAndValidate<unknown>({ enc: message.enc, sign: message.sign });
        expect(decoded).toStrictEqual(JSON.parse(message.plaintext));
      }
    }
  });

  test('a tampered signature is rejected', () => {
    const session = vectors.sessions[0]!;
    const app = new LanCrypto(session.lanipKey, session.keyId, 'app');
    app.establish(session);
    const message = session.devMessages[0]!;
    expect(() => app.decryptAndValidate({ enc: message.enc, sign: 'AAAA' }))
      .toThrow(/Invalid signature/);
  });

  test('control value bit fields match', () => {
    for (const vector of vectors.controlValue) {
      expect(control.clearChangeFlags(vector.control), `clearChangeFlags(${vector.control})`)
        .toBe(vector.cleared);
      for (const [field, expected] of Object.entries(vector.get)) {
        // null means the vectors carry no value: that bit pattern is not a
        // member of the enum. We return the raw bits rather than throw
        // mid-update, so there is nothing to compare.
        if (expected === null) continue;
        expect(
          control.get(vector.control, field as control.ControlField),
          `get(${vector.control}, ${field})`,
        ).toBe(expected);
      }
      for (const [key, expected] of Object.entries(vector.set)) {
        const [field, value] = key.split(':') as [control.ControlField, string];
        expect(
          control.set(vector.control, field, Number(value)),
          `set(${vector.control}, ${field}, ${value})`,
        ).toBe(expected);
      }
    }
  });

  test('Ayla app credentials match for every app code', () => {
    for (const [app, expected] of Object.entries(vectors.appCredentials)) {
      expect(appCredentials(app), `credentials for ${app}`).toStrictEqual(expected);
    }
  });

  test('model detection matches', () => {
    for (const [model, expected] of Object.entries(vectors.properties.families)) {
      expect(familyForModel(model), `family for "${model}"`).toBe(expected);
    }
  });

  test('AC property metadata matches', () => {
    const schema = SCHEMAS.ac;
    for (const [property, baseType] of Object.entries(vectors.properties.baseTypes)) {
      expect(schema.has(property), `missing property ${property}`).toBe(true);
      expect(schema.field(property).baseType, `base_type of ${property}`).toBe(baseType);
    }
    for (const [property, readOnly] of Object.entries(vectors.properties.readOnly)) {
      expect(schema.field(property).readOnly, `read_only of ${property}`).toBe(readOnly);
    }
    // No extra properties invented by the port.
    expect(schema.names.slice().sort())
      .toStrictEqual(Object.keys(vectors.properties.baseTypes).slice().sort());
  });

  test('scale/precision handling matches', () => {
    for (const vector of vectors.properties.quantize) {
      const schema = SCHEMAS[vector.schema as 'ac' | 'fgl'];
      expect(
        schema.quantize(vector.property, vector.input),
        `quantize ${vector.schema}.${vector.property}(${vector.input})`,
      ).toBe(vector.expected);
    }
    for (const vector of vectors.properties.toWire) {
      const schema = SCHEMAS[vector.schema as 'ac' | 'fgl'];
      expect(
        schema.toWire(vector.property, vector.input),
        `toWire ${vector.schema}.${vector.property}(${vector.input})`,
      ).toBe(vector.expected);
    }
    for (const vector of vectors.properties.parse) {
      const schema = SCHEMAS[vector.schema as 'ac' | 'fgl'];
      expect(
        schema.parse(vector.property, vector.input),
        `parse ${vector.schema}.${vector.property}(${vector.input})`,
      ).toBe(vector.expected);
    }
  });

  test('queued commands have the exact Ayla shape', () => {
    for (const vector of vectors.commands) {
      const device = vectorDevice();
      device.queueCommand(vector.property, vector.value);

      // t_work_mode also queues the power coupling first; take the last command.
      let payload = device.takeCommand();
      while (device.queueSize > 0) payload = device.takeCommand();

      const actual = JSON.parse(JSON.stringify(payload)) as {
        properties: { property: Record<string, unknown> }[];
      };
      // The id is random by design.
      const id = actual.properties[0]!.property.id as string;
      expect(id).toMatch(/^[A-Za-z0-9]{8}$/);
      delete actual.properties[0]!.property.id;
      expect(actual, `command for ${vector.property}`).toStrictEqual(vector.command);
    }
  });

  test('command orchestration matches the vectors', () => {
    for (const scenario of vectors.queueCommands) {
      const device = vectorDevice();
      if (scenario.control !== null) device.updateProperty('t_control_value', scenario.control);

      device.queueCommand(scenario.property, scenario.value);

      const commands: unknown[] = [];
      while (device.queueSize > 0) {
        const payload = JSON.parse(JSON.stringify(device.takeCommand())) as {
          properties?: { property: Record<string, unknown> }[];
        };
        for (const entry of payload.properties ?? []) delete entry.property.id;
        commands.push(payload);
      }

      if (scenario.raises) {
        // A deliberate divergence: the vectors stop early when a property has
        // no slot in the packed register (the display and 8 °C modes), which
        // would leave those controls permanently broken on register-driven
        // units — confirmed on real hardware. We send them as plain property
        // writes instead. Everything the vectors *do* carry must still match, in
        // order, so the divergence stays confined to what they gave up on.
        expect(
          commands.slice(0, scenario.commands.length),
          `${scenario.label} (up to where the vectors stop)`,
        ).toStrictEqual(scenario.commands);
        expect(
          commands.length,
          `${scenario.label}: expected this implementation to carry on past that point`,
        ).toBeGreaterThan(scenario.commands.length);
      } else {
        expect(commands, scenario.label).toStrictEqual(scenario.commands);
      }
    }
  });
});
