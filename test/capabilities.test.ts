/**
 * The Homey capability bindings, exercised for every family.
 *
 * Every writable binding must round-trip: whatever the wire reports, showing it
 * in Homey and writing that same value back has to land on the identical wire
 * value. This is exactly the drift class that once broke the Fujitsu fan-speed
 * picker and the display toggle, so it runs over the *property tables*, not
 * over hand-copied lists.
 */

import { describe, expect, test } from 'vitest';

import {
  BINDINGS,
  FAN,
  fanValues,
  type MappingContext,
  modeIdFor,
  readSwing,
  SWING_AXES,
  toCelsius,
  toFahrenheit,
  WORK_MODES,
  writeSwing,
} from '#drivers/ayla/capabilities.js';
import { AcWorkMode, type DeviceFamily, FglOperationMode, type Field, SCHEMAS } from '#lib/properties.js';
import { repoJson } from './helpers.js';

const FAMILIES = ['ac', 'fgl', 'fglb'] as const satisfies readonly DeviceFamily[];
const CELSIUS: MappingContext = { isFahrenheit: false };

/** Mirrors ProtocolDevice's #toWire: what a queued write puts on the wire. */
function toWire(field: Field, property: string, family: DeviceFamily, value: unknown): number | boolean {
  const schema = SCHEMAS[family];
  switch (field.kind) {
    case 'enum':
      return field.enum.value(value as string | number);
    case 'bool':
      return value === true || value === 1 || String(value).toUpperCase() === 'ON';
    case 'int':
      return schema.toWire(property, Number(value));
    case 'float':
      return Number(value);
  }
}

/**
 * Bindings that deliberately collapse a multi-value enum onto one button, for
 * units whose remote works that way. The exact profile cannot survive a
 * round-trip, so only the on/off meaning is asserted.
 */
const LOSSY_BINDINGS = new Set(['ayla_sleep_on']);

describe('capability bindings', () => {
  test('every binding points at a real property of its family', () => {
    for (const family of FAMILIES) {
      for (const binding of BINDINGS[family]) {
        expect(
          SCHEMAS[family].has(binding.property),
          `${family}: ${binding.capability} -> unknown property ${binding.property}`,
        ).toBe(true);
      }
    }
  });

  test('a button standing in for an enum at least preserves on and off', () => {
    for (const family of FAMILIES) {
      const schema = SCHEMAS[family];
      for (const binding of BINDINGS[family]) {
        if (!LOSSY_BINDINGS.has(binding.capability) || !binding.write) continue;
        const field = schema.field(binding.property);
        expect(field.kind, `${binding.capability} should stand in for an enum`).toBe('enum');
        if (field.kind !== 'enum') continue;

        for (const wire of field.enum.values) {
          const shown = binding.read(wire, CELSIUS);
          expect(typeof shown, `${binding.capability} must read as a boolean`).toBe('boolean');
          // "off" is the enum's zero; anything else means the feature is running.
          expect(shown, `${binding.capability}: ${wire} should read as ${wire !== 0}`).toBe(wire !== 0);
          const back: number | boolean = toWire(field, binding.property, family, binding.write(shown, CELSIUS));
          const written = Number(back);
          expect(
            written !== 0,
            `${binding.capability}: writing ${String(shown)} must stay ${shown ? 'on' : 'off'}`,
          ).toBe(shown);
        }
      }
    }
  });

  test('enum and switch bindings round-trip every wire value', () => {
    for (const family of FAMILIES) {
      const schema = SCHEMAS[family];
      for (const binding of BINDINGS[family]) {
        if (!binding.write || LOSSY_BINDINGS.has(binding.capability)) continue;
        const field = schema.field(binding.property);
        if (field.kind !== 'enum' && field.kind !== 'bool') continue;

        const wireValues = field.kind === 'enum' ? field.enum.values : [0, 1];
        for (const wire of wireValues) {
          const shown = binding.read(wire, CELSIUS) as string | boolean | undefined;
          if (shown === undefined) continue;
          const written = toWire(field, binding.property, family, binding.write(shown, CELSIUS));
          expect(
            Number(written),
            `${family}: ${binding.capability} read ${wire} -> "${String(shown)}" -> wrote ${String(written)}`,
          ).toBe(wire);
        }
      }
    }
  });

  test('temperatures round-trip on the wire grid', () => {
    const fahrenheit: MappingContext = { isFahrenheit: true };
    for (let f = 60; f <= 90; f++) {
      const celsius = toCelsius(f);
      const back = toFahrenheit(celsius);
      // 1 °F is coarser than the 0.5 °C display grid, so an exact round-trip is
      // not always possible; one degree is the acceptable loss.
      expect(Math.abs(back - f), `°F ${f} -> °C ${celsius} -> °F ${back}`).toBeLessThanOrEqual(1);
    }
    const binding = BINDINGS.ac.find((entry) => entry.capability === 'target_temperature')!;
    for (let c = 16; c <= 30; c++) {
      expect(binding.read(c, CELSIUS)).toBe(c);
      expect(binding.write!(c, CELSIUS)).toBe(c);
      expect(binding.write!(c, fahrenheit)).toBe(toFahrenheit(c));
    }
  });

  test('work-mode tables only name real enum members', () => {
    const enums = { ac: AcWorkMode, fgl: FglOperationMode, fglb: FglOperationMode } as const;
    for (const family of FAMILIES) {
      for (const [id, name] of Object.entries(WORK_MODES[family])) {
        expect(
          () => enums[family].value(name),
          `${family}: mode "${id}" maps to unknown enum name ${name}`,
        ).not.toThrow();
        expect(modeIdFor(family, name), `${family}: ${name} must map back to ${id}`).toBe(id);
      }
    }
  });

  test('bindings only use capabilities the driver declares', () => {
    const compose = repoJson<{ capabilities: string[] }>('drivers/ayla/driver.compose.json');
    const declared = new Set(compose.capabilities);
    for (const family of FAMILIES) {
      for (const binding of BINDINGS[family]) {
        expect(
          declared.has(binding.capability),
          `${family}: ${binding.capability} is not in driver.compose.json`,
        ).toBe(true);
      }
    }
  });

  test('enum pickers show an id for every readable wire value', () => {
    const pickers = ['ayla_sleep', 'ayla_swing_angle'];
    for (const capability of pickers) {
      const definition = repoJson<{ values: { id: string }[] }>(
        `.homeycompose/capabilities/${capability}.json`,
      );
      const ids = new Set(definition.values.map((value) => value.id));
      for (const family of FAMILIES) {
        const binding = BINDINGS[family].find((entry) => entry.capability === capability);
        if (!binding) continue;
        const field = SCHEMAS[family].field(binding.property);
        if (field.kind !== 'enum') continue;
        for (const wire of field.enum.values) {
          const shown = binding.read(wire, CELSIUS) as string | undefined;
          if (shown === undefined) continue;
          expect(
            ids.has(shown),
            `${family}: ${capability} shows "${shown}" for ${wire}, which the picker does not declare`,
          ).toBe(true);
        }
      }
    }
  });
});

describe('swing', () => {
  test('every axis points at a real property of its family', () => {
    for (const family of FAMILIES) {
      const { vertical, horizontal } = SWING_AXES[family];
      for (const property of [vertical, horizontal]) {
        if (!property) continue;
        expect(SCHEMAS[family].has(property), `${family}: unknown swing property ${property}`).toBe(true);
      }
    }
  });

  test('every axis combination round-trips through ayla_swing + swing_mode', () => {
    for (const vertical of [false, true]) {
      for (const horizontal of [false, true]) {
        const { on, direction } = readSwing(vertical, horizontal);
        expect(on).toBe(vertical || horizontal);
        // Off has no direction of its own; any remembered one must still write off.
        for (const shown of direction ? [direction] : (['vertical', 'horizontal', 'both'] as const)) {
          expect(writeSwing(on, shown), `${String(vertical)}/${String(horizontal)} via ${shown}`)
            .toStrictEqual({ vertical, horizontal });
        }
      }
    }
  });
});

describe('fan', () => {
  interface Values {
    values?: { id: string }[];
  }
  const ids = (values: { id: string }[] | undefined): string[] => (values ?? []).map((value) => value.id);
  const compose = repoJson<{ capabilitiesOptions: Record<string, Values> }>('drivers/ayla/driver.compose.json');
  const manifest = ids(compose.capabilitiesOptions.fan_mode?.values);

  test('every readable wire value is a picker value of its family, and writes back', () => {
    for (const family of FAMILIES) {
      const fan = FAN[family]!;
      const field = SCHEMAS[family].field(fan.property);
      expect(field.kind, `${family}: ${fan.property} should be an enum`).toBe('enum');
      if (field.kind !== 'enum') continue;
      for (const wire of field.enum.values) {
        const id = fan.codec.read(wire);
        expect(id, `${family}: wire ${wire} has no id`).toBeDefined();
        expect(fanValues(fan), `${family}: "${id}" is neither auto nor a level`).toContain(id);
        expect(fan.codec.write(id), `${family}: "${id}" must write ${wire}`).toBe(wire);
      }
    }
  });

  test("the widened fan_mode picker offers every family's speeds, in order", () => {
    // Each device trims the picker to its family; the manifest holds the superset.
    expect(manifest).toStrictEqual(fanValues(FAN.ac!));
    for (const family of FAMILIES) {
      const values = fanValues(FAN[family]!);
      expect(manifest.filter((id) => values.includes(id)), `${family} speeds out of order`).toStrictEqual(values);
    }
  });

  test('the fan Flow cards offer the same speeds as the picker', () => {
    interface Card {
      id: string;
      args?: Values[];
    }
    const flow = repoJson<Record<string, Card[]>>('drivers/ayla/driver.flow.compose.json');
    const cards = Object.values(flow).flat().filter((card) => /^(set_)?fan_speed/.test(card.id));
    expect(cards.map((card) => card.id).sort()).toStrictEqual(['fan_speed_changed', 'fan_speed_is', 'set_fan_speed']);
    for (const card of cards) {
      expect(ids(card.args?.[0]?.values), card.id).toStrictEqual(manifest);
    }
  });
});
