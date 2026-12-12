/**
 * The translation layer between Ayla properties and Homey capabilities.
 *
 * Kept as data rather than a wall of if/else so the two directions stay
 * symmetrical and adding a property is a one-line change. Three controls do
 * not fit one property to one capability, so device.ts handles them directly:
 * power and mode (two properties, coupled on the units), swing (two axis
 * properties onto `ayla_swing` + `swing_mode`) and fan speed (one property
 * onto `fan_mode` + `fan_speed`). Their pure mappings live here.
 */

import type { Enum } from '#lib/enum.js';
import {
  type DeviceFamily,
  FanSpeed,
  FglFanSpeed,
  type PropertyValue,
  roundHalfToEven,
  SleepMode,
  VertiSweep,
} from '#lib/properties.js';

export interface MappingContext {
  /** The unit reports temperatures in Fahrenheit. Homey always shows Celsius. */
  isFahrenheit: boolean;
}

export interface Binding {
  capability: string;
  property: string;
  /** Protocol value -> capability value. Return undefined to skip the update. */
  read(value: PropertyValue, ctx: MappingContext): unknown;
  /** Capability value -> protocol value. Absent for read-only capabilities. */
  write?(value: unknown, ctx: MappingContext): string | number | boolean;
}

export const toCelsius = (f: number): number => roundHalfToEven(((f - 32) * 5) / 9 * 2) / 2;
export const toFahrenheit = (c: number): number => roundHalfToEven((c * 9) / 5 + 32);

/**
 * `invert` handles enums like Dimmer, where the wire value 0 means ON. Only the
 * numeric read path needs it: writes go out as enum *names*, and the name 'ON'
 * already maps to the inverted value.
 */
const bool = (capability: string, property: string, invert = false): Binding => ({
  capability,
  property,
  read: (value) => {
    if (value === null) return undefined;
    const on = value === true || value === 1;
    return invert ? !on : on;
  },
  write: (value) => (value === true ? 'ON' : 'OFF'),
});

/** Wire enum value <-> Homey id, in both directions. */
export interface EnumCodec {
  read(value: PropertyValue): string | undefined;
  write(id: unknown): number;
}

/**
 * Ids are the lower-cased wire enum names, derived from the property tables so
 * the two can never drift apart. Where a shared id has a different wire name
 * (FGLair's lowest fan speed), `idByValue` renames just that entry — in both
 * directions.
 */
const enumCodec = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  wire: Enum<any>,
  idByValue: Record<number, string> = {},
): EnumCodec => {
  const overridden = new Map(Object.entries(idByValue).map(([value, id]) => [id, Number(value)]));
  return {
    read: (value) => {
      if (typeof value !== 'number') return undefined;
      return idByValue[value] ?? wire.nameOr(value, undefined)?.toLowerCase();
    },
    write: (value) => {
      const id = String(value).toLowerCase();
      return overridden.get(id) ?? wire.value(id);
    },
  };
};

/** Bind an enum property to a picker whose ids follow `enumCodec`. */
const enumPick = (
  capability: string,
  property: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  wire: Enum<any>,
  idByValue: Record<number, string> = {},
): Binding => ({ capability, property, ...enumCodec(wire, idByValue) });

const temperature = (capability: string, property: string, writable: boolean): Binding => ({
  capability,
  property,
  read: (value, ctx) => {
    if (typeof value !== 'number') return undefined;
    return ctx.isFahrenheit ? toCelsius(value) : value;
  },
  ...(writable
    ? {
      write: (value: unknown, ctx: MappingContext) => {
        // Left unrounded on purpose: the schema quantizes to the property's
        // precision on queue, half to even.
        const celsius = Number(value);
        return ctx.isFahrenheit ? toFahrenheit(celsius) : celsius;
      },
    }
    : {}),
});

const AC_BINDINGS: Binding[] = [
  temperature('target_temperature', 't_temp', true),
  temperature('measure_temperature', 'f_temp_in', false),
  {
    capability: 'measure_humidity',
    property: 'f_humidity',
    read: (value) => (typeof value === 'number' ? value : undefined),
  },
  enumPick('ayla_sleep', 't_sleep', SleepMode),
  // The same property, for units whose remote has one Sleep button rather than
  // numbered profiles. Exactly one of the two is kept, per device settings.
  {
    capability: 'ayla_sleep_on',
    property: 't_sleep',
    read: (value) => (typeof value === 'number' ? value !== SleepMode.of('STOP') : undefined),
    write: (value) => (value === true ? 'ONE' : 'STOP'),
  },
  enumPick('ayla_swing_angle', 't_swing_angle', VertiSweep),
  bool('ayla_quiet', 't_fan_mute'),
  bool('ayla_eco', 't_eco'),
  bool('ayla_turbo', 't_temp_heatcold'),
  bool('ayla_eight_heat', 't_temp_eight'),
  // Dimmer is inverted on the wire: ON is 0.
  bool('ayla_display', 't_backlight', true),
  {
    capability: 'alarm_generic.filter',
    property: 'f_filterclean',
    read: (value) => value === true || value === 1,
  },
];

/**
 * Fujitsu FGLair units expose the same ideas under different names. Built from
 * their property tables, but untested against hardware.
 */
const FGL_BINDINGS: Binding[] = [
  {
    capability: 'target_temperature',
    property: 'adjust_temperature',
    read: (value) => (typeof value === 'number' ? value : undefined),
    write: (value) => Number(value),
  },
  {
    capability: 'measure_temperature',
    property: 'display_temperature',
    read: (value) => (typeof value === 'number' ? value : undefined),
  },
  bool('ayla_eco', 'economy_mode'),
  bool('ayla_turbo', 'powerful_mode'),
  bool('ayla_quiet', 'outdoor_low_noise'),
];

const FGLB_BINDINGS: Binding[] = FGL_BINDINGS.filter(
  (binding) => !['outdoor_low_noise', 'powerful_mode'].includes(binding.property),
);

export const BINDINGS: Readonly<Record<DeviceFamily, Binding[]>> = {
  ac: AC_BINDINGS,
  fgl: FGL_BINDINGS,
  fglb: FGLB_BINDINGS,
  humidifier: [],
};

// --- swing: two axis switches onto `ayla_swing` + `swing_mode` -------------

export type SwingDirection = 'vertical' | 'horizontal' | 'both';

export interface SwingAxes {
  vertical?: string;
  horizontal?: string;
}

/** The on/off property of each louvre axis, per family. */
export const SWING_AXES: Readonly<Record<DeviceFamily, SwingAxes>> = {
  ac: { vertical: 't_fan_power', horizontal: 't_fan_leftright' },
  fgl: { vertical: 'af_vertical_swing', horizontal: 'af_horizontal_swing' },
  fglb: {},
  humidifier: {},
};

/**
 * Both axes off leaves the direction undefined, so `swing_mode` keeps showing
 * the last one — which is also what switching swing back on restores.
 */
export function readSwing(vertical: boolean, horizontal: boolean): { on: boolean; direction?: SwingDirection } {
  if (vertical && horizontal) return { on: true, direction: 'both' };
  if (vertical) return { on: true, direction: 'vertical' };
  if (horizontal) return { on: true, direction: 'horizontal' };
  return { on: false };
}

export function writeSwing(on: boolean, direction: SwingDirection): { vertical: boolean; horizontal: boolean } {
  return {
    vertical: on && direction !== 'horizontal',
    horizontal: on && direction !== 'vertical',
  };
}

// --- fan: one speed enum onto `fan_mode` + `fan_speed` ----------------------

export type FanMode = 'auto' | 'on';

export interface FanSpec {
  property: string;
  codec: EnumCodec;
  /** The manual speeds, slowest first. Everything else on the wire is auto. */
  levels: readonly string[];
}

const FGL_FAN: FanSpec = {
  property: 'fan_speed',
  // The wire calls speed 0 DIFFUSE/QUIET; the shared id for it is "lower".
  codec: enumCodec(FglFanSpeed, { 0: 'lower' }),
  levels: ['lower', 'low', 'medium', 'high'],
};

export const FAN: Readonly<Record<DeviceFamily, FanSpec | undefined>> = {
  ac: {
    property: 't_fan_speed',
    codec: enumCodec(FanSpeed),
    levels: ['lower', 'low', 'medium', 'high', 'higher'],
  },
  fgl: FGL_FAN,
  fglb: FGL_FAN,
  humidifier: undefined,
};

/**
 * A named speed as Homey's standard pair: level i of n becomes (i + 1) / n, so
 * the fastest is always 1. Auto carries no speed; `fan_speed` keeps the last
 * manual one.
 */
export function fanFromId(id: string, levels: readonly string[]): { mode: FanMode; speed?: number } | undefined {
  if (id === 'auto') return { mode: 'auto' };
  const index = levels.indexOf(id);
  if (index < 0) return undefined;
  return { mode: 'on', speed: (index + 1) / levels.length };
}

/**
 * The reverse, snapping any slider position to the nearest level — the bottom
 * of the slider included, since an AC fan cannot be stopped on its own. With no
 * speed known yet, manual starts at medium.
 */
export function fanToId(mode: unknown, speed: unknown, levels: readonly string[]): string {
  if (mode !== 'on') return 'auto';
  if (typeof speed !== 'number') return levels.includes('medium') ? 'medium' : levels[0]!;
  const index = Math.round(speed * levels.length) - 1;
  return levels[Math.min(Math.max(index, 0), levels.length - 1)]!;
}

/** Homey mode id <-> protocol work-mode name, per family. */
export const WORK_MODES: Readonly<Record<DeviceFamily, Readonly<Record<string, string>>>> = {
  ac: {
    auto: 'AUTO',
    cool: 'COOL',
    heat: 'HEAT',
    dry: 'DRY',
    fan: 'FAN',
  },
  fgl: {
    auto: 'AUTO',
    cool: 'COOL',
    heat: 'HEAT',
    dry: 'DRY',
    fan: 'FAN_ONLY',
  },
  fglb: {
    auto: 'AUTO',
    cool: 'COOL',
    heat: 'HEAT',
    dry: 'DRY',
    fan: 'FAN_ONLY',
  },
  humidifier: {},
};

export function modeIdFor(family: DeviceFamily, protocolName: string): string | undefined {
  return Object.entries(WORK_MODES[family]).find(([, name]) => name === protocolName)?.[0];
}
