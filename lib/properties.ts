/**
 * Property tables for every supported device family.
 *
 * Each property carries the Ayla `base_type`, the read-only flag,
 * scale/precision and an optional parser, modelled as a discriminated union so
 * the compiler knows which knobs each kind of property actually has.
 *
 * Stored representation:
 *   - enum properties hold their NUMERIC value, as the wire does
 *   - bool properties hold a JS boolean
 *   - int/float properties hold a number
 *   - `null` means "never reported by this unit"
 */

import { Enum } from './enum.js';

// --- enums ------------------------------------------------------------------

export const AirFlowState = new Enum({
  OFF: 0,
  VERTICAL_ONLY: 1,
  HORIZONTAL_ONLY: 2,
  VERTICAL_AND_HORIZONTAL: 3,
});
export const FanSpeed = new Enum({
  AUTO: 0,
  LOWER: 5,
  LOW: 6,
  MEDIUM: 7,
  HIGH: 8,
  HIGHER: 9,
});
export const VertiSweep = new Enum({
  SWEEP: 0,
  AUTO: 1,
  ANGLE1: 2,
  ANGLE2: 3,
  ANGLE3: 4,
  ANGLE4: 5,
  ANGLE5: 6,
  ANGLE6: 7,
});
export const SleepMode = new Enum({
  STOP: 0,
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
});
export const StateMachine = new Enum({
  FANONLY: 0,
  HEAT: 1,
  COOL: 2,
  DRY: 3,
  AUTO: 4,
  FAULTSHIELD: 5,
  POWEROFF: 6,
  OFFLINE: 7,
  READONLYSHARED: 8,
});
export const AcWorkMode = new Enum({
  FAN: 0,
  HEAT: 1,
  COOL: 2,
  DRY: 3,
  AUTO: 4,
});
export const AirFlow = new Enum({ OFF: 0, ON: 1 });
export const DeviceErrorStatus = new Enum({ NORMALSTATE: 0, FAULTSTATE: 1 });
/** Note the inversion: the indoor display is lit at 0. */
export const Dimmer = new Enum({ ON: 0, OFF: 1 });
export const DoubleFrequency = new Enum({ OFF: 0, ON: 1 });
export const Economy = new Enum({ OFF: 0, ON: 1 });
export const Powerful = new Enum({ OFF: 0, ON: 1 });
export const EightHeat = new Enum({ OFF: 0, ON: 1 });
export const FastColdHeat = new Enum({ OFF: 0, ON: 1 });
export const Power = new Enum({ OFF: 0, ON: 1 });
export const Quiet = new Enum({ OFF: 0, ON: 1 });
export const TemperatureUnit = new Enum({ CELSIUS: 0, FAHRENHEIT: 1 });
export const HumidifierWorkMode = new Enum({ NORMAL: 0, NIGHTLIGHT: 1, SLEEP: 2 });
export const HumidifierWater = new Enum({ OK: 0, NO_WATER: 1 });
export const Mist = new Enum({ SMALL: 1, MIDDLE: 2, BIG: 3 });
export const MistState = new Enum({ OFF: 0, ON: 1 });
export const FglOperationMode = new Enum({
  OFF: 0,
  ON: 1,
  AUTO: 2,
  COOL: 3,
  DRY: 4,
  FAN_ONLY: 5,
  FAN: 5,
  HEAT: 6,
});
export const FglFanSpeed = new Enum({
  DIFFUSE: 0,
  QUIET: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  AUTO: 4,
});
export const OutdoorLowNoise = new Enum({ OFF: 0, ON: 1 });
export const Getprop = new Enum({ OFF: 0, ON: 1 });
export const Refresh = new Enum({ OFF: 0, ON: 1 });

// --- field descriptors ------------------------------------------------------

/** The `base_type` Ayla expects inside a command payload. */
export type AylaBaseType = 'integer' | 'boolean' | 'decimal' | 'string';

export type PropertyValue = number | boolean | null;

interface FieldCommon {
  readonly baseType: AylaBaseType;
  readonly readOnly: boolean;
}

export interface EnumField extends FieldCommon {
  readonly kind: 'enum';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly enum: Enum<any>;
  readonly default: number | null;
}

export interface BoolField extends FieldCommon {
  readonly kind: 'bool';
  readonly default: boolean | null;
}

export interface IntField extends FieldCommon {
  readonly kind: 'int';
  readonly default: number | null;
  /** Wire value × scale = real-world value (FGL reports tenths of a degree). */
  readonly scale: number;
  /** Real-world values snap to this step. */
  readonly precision: number;
}

export interface FloatField extends FieldCommon {
  readonly kind: 'float';
  readonly default: number | null;
  readonly parse?: (raw: unknown) => number;
}

export type Field = EnumField | BoolField | IntField | FloatField;

/**
 * Rounds half to even (banker's rounding), which is what the property scaling
 * expects — *not* half away from zero. 0.5 -> 0 and 1.5 -> 2.
 */
export function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const enumOf = (e: Enum<any>, baseType: AylaBaseType, def: string, readOnly = false): EnumField => ({
  kind: 'enum',
  enum: e,
  baseType,
  readOnly,
  default: e.value(def),
});
const bool = (readOnly: boolean, def: boolean | null = false): BoolField => ({
  kind: 'bool',
  baseType: 'boolean',
  readOnly,
  default: def,
});
const int = (
  readOnly: boolean,
  def: number | null,
  { scale = 1, precision = 1 }: { scale?: number; precision?: number } = {},
): IntField => ({
  kind: 'int',
  baseType: 'integer',
  readOnly,
  default: def,
  scale,
  precision,
});
const float = (
  readOnly: boolean,
  def: number | null,
  options: { baseType?: AylaBaseType; parse?: (raw: unknown) => number } = {},
): FloatField => ({
  kind: 'float',
  baseType: options.baseType ?? 'decimal',
  readOnly,
  default: def,
  parse: options.parse,
});

/** FGL units report temperature as (raw - 5000) / 50, snapped to half degrees. */
const fglTemperature = (raw: unknown): number => roundHalfToEven((Number(raw) - 5000) / 50) / 2;

/** Every f_e_* flag shares the same shape. */
const faultFlags = (...names: string[]): Record<string, Field> =>
  Object.fromEntries(names.map((name) => [name, bool(true)]));

// --- device family tables ---------------------------------------------------

export const AC_PROPERTIES = {
  ...faultFlags(
    'f_e_arkgrille',
    'f_e_incoiltemp',
    'f_e_incom',
    'f_e_indisplay',
    'f_e_ineeprom',
    'f_e_inele',
    'f_e_infanmotor',
    'f_e_inhumidity',
    'f_e_inkeys',
    'f_e_inlow',
    'f_e_intemp',
    'f_e_invzero',
    'f_e_outcoiltemp',
    'f_e_outeeprom',
    'f_e_outgastemp',
    'f_e_outmachine2',
    'f_e_outmachine',
    'f_e_outtemp',
    'f_e_outtemplow',
    'f_e_push',
  ),
  f_electricity: int(true, 100),
  f_filterclean: bool(true),
  f_humidity: int(true, 50),
  f_power_display: bool(true),
  f_temp_in: float(true, 81.0),
  f_voltage: int(true, 0),
  t_backlight: enumOf(Dimmer, 'boolean', 'OFF'),
  t_control_value: int(false, null),
  t_device_info: bool(false),
  t_display_power: bool(false, null),
  t_eco: enumOf(Economy, 'boolean', 'OFF'),
  t_fan_leftright: enumOf(AirFlow, 'boolean', 'OFF'),
  t_fan_mute: enumOf(Quiet, 'boolean', 'OFF'),
  t_fan_power: enumOf(AirFlow, 'boolean', 'OFF'),
  t_fan_speed: enumOf(FanSpeed, 'integer', 'AUTO'),
  t_ftkt_start: int(false, null),
  t_power: enumOf(Power, 'boolean', 'ON'),
  t_run_mode: enumOf(DoubleFrequency, 'boolean', 'OFF'),
  t_setmulti_value: int(false, null),
  t_sleep: enumOf(SleepMode, 'integer', 'STOP'),
  t_swing_angle: enumOf(VertiSweep, 'integer', 'AUTO'),
  t_temp: int(false, 81),
  t_temp_eight: enumOf(EightHeat, 'boolean', 'OFF'),
  t_temp_heatcold: enumOf(FastColdHeat, 'boolean', 'OFF'),
  t_temptype: enumOf(TemperatureUnit, 'boolean', 'FAHRENHEIT'),
  t_work_mode: enumOf(AcWorkMode, 'integer', 'AUTO'),
} satisfies Record<string, Field>;

export const HUMIDIFIER_PROPERTIES = {
  humi: int(false, 0),
  mist: enumOf(Mist, 'integer', 'SMALL'),
  mistSt: enumOf(MistState, 'integer', 'OFF', true),
  realhumi: int(true, 0),
  remain: int(true, 0),
  switch: enumOf(Power, 'boolean', 'ON'),
  temp: int(true, 81),
  timer: int(false, -1),
  water: enumOf(HumidifierWater, 'boolean', 'OK', true),
  workmode: enumOf(HumidifierWorkMode, 'integer', 'NORMAL'),
} satisfies Record<string, Field>;

export const FGL_PROPERTIES = {
  operation_mode: enumOf(FglOperationMode, 'integer', 'AUTO'),
  fan_speed: enumOf(FglFanSpeed, 'integer', 'AUTO'),
  adjust_temperature: int(false, 25, { scale: 0.1, precision: 0.5 }),
  display_temperature: float(true, 25, { baseType: 'integer', parse: fglTemperature }),
  outdoor_temperature: float(true, 25, { baseType: 'integer', parse: fglTemperature }),
  af_vertical_direction: int(false, 3),
  af_vertical_swing: enumOf(AirFlow, 'boolean', 'OFF'),
  af_horizontal_direction: int(false, 3),
  af_horizontal_swing: enumOf(AirFlow, 'boolean', 'OFF'),
  economy_mode: enumOf(Economy, 'boolean', 'OFF'),
  powerful_mode: enumOf(Powerful, 'boolean', 'OFF'),
  outdoor_low_noise: enumOf(OutdoorLowNoise, 'boolean', 'OFF'),
  get_prop: enumOf(Getprop, 'boolean', 'OFF'),
  get_prop2: enumOf(Getprop, 'boolean', 'OFF'),
  refresh: enumOf(Refresh, 'boolean', 'OFF'),
} satisfies Record<string, Field>;

export const FGLB_PROPERTIES = {
  operation_mode: enumOf(FglOperationMode, 'integer', 'AUTO'),
  fan_speed: enumOf(FglFanSpeed, 'integer', 'AUTO'),
  adjust_temperature: int(false, 25, { scale: 0.1, precision: 0.5 }),
  display_temperature: float(true, 25, { baseType: 'integer', parse: fglTemperature }),
  af_vertical_move_step1: int(false, 3),
  af_horizontal_move_step1: int(false, 3),
  economy_mode: enumOf(Economy, 'boolean', 'OFF'),
} satisfies Record<string, Field>;

// --- schema -----------------------------------------------------------------

export class UnknownPropertyError extends Error {
  constructor(schema: string, property: string) {
    super(`Unknown property "${property}" for ${schema}.`);
    this.name = 'UnknownPropertyError';
  }
}

export class PropertySchema {
  readonly name: string;

  readonly fields: ReadonlyMap<string, Field>;

  constructor(name: string, fields: Record<string, Field>) {
    this.name = name;
    this.fields = new Map(Object.entries(fields));
  }

  get names(): string[] {
    return [...this.fields.keys()];
  }

  has(property: string): boolean {
    return this.fields.has(property);
  }

  field(property: string): Field {
    const field = this.fields.get(property);
    if (!field) throw new UnknownPropertyError(this.name, property);
    return field;
  }

  defaults(): Map<string, PropertyValue> {
    return new Map([...this.fields].map(([name, field]) => [name, field.default]));
  }

  /** Turn a raw wire value into the stored representation. */
  parse(property: string, raw: unknown): PropertyValue {
    const field = this.field(property);
    switch (field.kind) {
      case 'enum':
        return field.enum.value(raw as string | number | boolean);
      case 'bool':
        return Boolean(typeof raw === 'string' ? Number(raw) : raw);
      case 'int':
        return Math.trunc(Number(raw));
      case 'float':
        return field.parse ? field.parse(raw) : Number(raw);
    }
  }

  /**
   * Snap a stored int value onto its precision grid. Only `int` fields carry
   * scale/precision; everything else is returned untouched.
   */
  quantize(property: string, value: PropertyValue): PropertyValue {
    const field = this.field(property);
    if (field.kind !== 'int' || typeof value !== 'number') return value;
    return roundHalfToEven((value * field.scale) / field.precision) * field.precision;
  }

  /** Inverse of {@link quantize}: real-world value -> integer wire value. */
  toWire(property: string, value: number): number {
    const field = this.field(property);
    if (field.kind !== 'int') throw new TypeError(`${property} is not an integer property.`);
    return roundHalfToEven((roundHalfToEven(value / field.precision) * field.precision) / field.scale);
  }
}

export type DeviceFamily = 'ac' | 'fgl' | 'fglb' | 'humidifier';

export const SCHEMAS: Readonly<Record<DeviceFamily, PropertySchema>> = {
  ac: new PropertySchema('AcProperties', AC_PROPERTIES),
  fgl: new PropertySchema('FglProperties', FGL_PROPERTIES),
  fglb: new PropertySchema('FglBProperties', FGLB_PROPERTIES),
  humidifier: new PropertySchema('HumidifierProperties', HUMIDIFIER_PROPERTIES),
};

const MODEL_FAMILIES: readonly [RegExp, DeviceFamily][] = [
  [/^AP-W[ACDF]\dE$/, 'fgl'],
  [/^AP-WB\dE$/, 'fglb'],
  [/^0001-0401-000[12]$/, 'humidifier'],
];

/** 'AP-WC2E' -> 'fgl'; '0001-0401-0001' -> 'humidifier'; anything else -> 'ac'. */
export function familyForModel(model: string | null | undefined): DeviceFamily {
  const value = String(model ?? '');
  return MODEL_FAMILIES.find(([pattern]) => pattern.test(value))?.[1] ?? 'ac';
}

/** Human labels for the fault flags, as the vendor apps present them. */
export const FAULT_LABELS: Readonly<Record<string, string>> = {
  f_e_arkgrille: 'Cabinet grille protection alarm',
  f_e_incoiltemp: 'Indoor coil temperature sensor fault',
  f_e_incom: 'Indoor/outdoor communication fault',
  f_e_indisplay: 'Indoor control panel to display panel communication fault',
  f_e_ineeprom: 'Indoor control panel EEPROM error',
  f_e_inele: 'Indoor control panel to power panel communication fault',
  f_e_infanmotor: 'Indoor fan motor abnormal',
  f_e_inhumidity: 'Indoor humidity sensor fault',
  f_e_inkeys: 'Indoor control panel to keyboard communication fault',
  f_e_inlow: 'Indoor low fault',
  f_e_intemp: 'Indoor temperature sensor fault',
  f_e_invzero: 'Indoor voltage zero-crossing detection fault',
  f_e_outcoiltemp: 'Outdoor coil temperature sensor fault',
  f_e_outeeprom: 'Outdoor EEPROM error',
  f_e_outgastemp: 'Exhaust temperature sensor fault',
  f_e_outmachine2: 'Outdoor unit fault 2',
  f_e_outmachine: 'Outdoor unit fault',
  f_e_outtemp: 'Outdoor ambient temperature sensor fault',
  f_e_outtemplow: 'Outdoor low temperature fault',
  f_e_push: 'WiFi module to indoor control panel communication fault',
};

export const FAULT_PROPERTIES = Object.keys(FAULT_LABELS);
