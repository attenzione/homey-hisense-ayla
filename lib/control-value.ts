/**
 * Codec for `t_control_value`, the packed 32-bit register some units use
 * instead of individual properties.
 *
 * Layout: every field occupies `width` bits at
 * `shift`, preceded by a single "changed" marker bit. Reading takes the field
 * bits; writing rewrites marker+field as `(value << 1) | 1`, so the unit knows
 * which fields the message actually means to change. The marker bits have to be
 * cleared again before composing the next value.
 *
 * JS bitwise operators are signed 32-bit, so every result is normalised with
 * `>>> 0`.
 */

import {
  AcWorkMode, AirFlow, Economy, FanSpeed, FastColdHeat, Power, Quiet, TemperatureUnit,
} from './properties.js';
import type { Enum } from './enum.js';

interface Slot {
  /** Bit offset of the field itself; the change marker sits at `shift - 1`. */
  readonly shift: number;
  readonly width: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly enum?: Enum<any>;
}

const LAYOUT = {
  fanSpeed: { shift: 1, width: 4, enum: FanSpeed },
  power: { shift: 6, width: 1, enum: Power },
  workMode: { shift: 9, width: 3, enum: AcWorkMode },
  heatCold: { shift: 13, width: 1, enum: FastColdHeat },
  eco: { shift: 15, width: 1, enum: Economy },
  temp: { shift: 17, width: 6 },
  fanPower: { shift: 25, width: 1, enum: AirFlow },
  fanLr: { shift: 27, width: 1, enum: AirFlow },
  fanMute: { shift: 29, width: 1, enum: Quiet },
  tempType: { shift: 31, width: 1, enum: TemperatureUnit },
} as const satisfies Record<string, Slot>;

export type ControlField = keyof typeof LAYOUT;

const u32 = (value: number): number => value >>> 0;

/**
 * Bit mask keeping every field but no change markers.
 *
 * It clears the ten markers *and bit 7*, which belongs to no field in the
 * layout. Preserving bit 7 instead was tried against an AEH-W4E1 on the theory
 * that it carried the sleep state the register cannot otherwise express; it
 * changed nothing, so it stays in the mask.
 */
export const CHANGE_FLAG_MASK = 2868817502;

/** Read one field out of a packed control value. */
export function get(control: number, field: ControlField): number {
  const { shift, width } = LAYOUT[field];
  return (u32(control) >>> shift) & ((1 << width) - 1);
}

/** Write one field, setting its change marker. */
export function set(control: number, field: ControlField, value: number | string | boolean): number {
  const slot: Slot = LAYOUT[field];
  const numeric = slot.enum ? slot.enum.value(value) : Number(value);
  const markerShift = slot.shift - 1;
  const clear = ((1 << (slot.width + 1)) - 1) << markerShift;
  return u32((control & ~clear) | (((numeric << 1) | 1) << markerShift));
}

/**
 * Drop every change marker. Must be applied before building a new command,
 * otherwise the unit re-applies fields the user did not touch.
 */
export function clearChangeFlags(control: number): number;
export function clearChangeFlags(control: null | undefined): null | undefined;
export function clearChangeFlags(control: number | null | undefined): number | null | undefined {
  if (control === null || control === undefined) return control;
  return u32(control & CHANGE_FLAG_MASK);
}

/** Apply several fields at once, e.g. `update(0, { power: 'ON', temp: 22 })`. */
export function update(
  control: number,
  changes: Partial<Record<ControlField, number | string | boolean>>,
): number {
  let next = control;
  for (const [field, value] of Object.entries(changes) as [ControlField, number | string | boolean][]) {
    next = set(next, field, value);
  }
  return next;
}

/** Which protocol property each control field stands in for. */
export const PROPERTY_TO_FIELD: Readonly<Record<string, ControlField>> = {
  t_power: 'power',
  t_fan_speed: 'fanSpeed',
  t_work_mode: 'workMode',
  t_temp_heatcold: 'heatCold',
  t_eco: 'eco',
  t_temp: 'temp',
  t_fan_power: 'fanPower',
  t_fan_leftright: 'fanLr',
  t_fan_mute: 'fanMute',
  t_temptype: 'tempType',
};

export const FIELD_TO_PROPERTY: Readonly<Record<ControlField, string>> = Object.fromEntries(
  Object.entries(PROPERTY_TO_FIELD).map(([property, field]) => [field, property]),
) as Record<ControlField, string>;
