/**
 * Protocol-level device: everything about talking to one air conditioner that
 * has nothing to do with Homey.
 *
 * One class covers every family: rather than a subclass per family with two
 * hand-written accessors per property, the differences that actually exist are
 * expressed as data:
 *   - which property table applies (see properties.ts)
 *   - which properties the climate layer should read (`topics`)
 *   - whether power is a separate property that has to be coupled to the mode
 */

import * as control from './control-value.js';
import { type Envelope, type KeyExchange, type KeyExchangeReply, LanCrypto, randomAlphanum } from './encryption.js';
import { Emitter } from './events.js';
import {
  type DeviceFamily,
  familyForModel,
  type Field,
  type PropertySchema,
  type PropertyValue,
  SCHEMAS,
} from './properties.js';

import type { TempType } from './app-registry.js';

export type { TempType };

export interface DeviceConfig {
  /** Friendly name as configured in the vendor app. */
  name: string;
  /** App code, e.g. 'hisense-eu'. */
  app: string;
  model: string;
  ip: string;
  /** The unit's own HTTP port. Real modules always use 80. */
  port?: number;
  mac: string;
  lanipKey: string;
  lanipKeyId: number;
  tempType: TempType;
  dsn?: string;
  swVersion?: string;
  /**
   * Seconds the unit honours a `local_reg` record for, as reported by the Ayla
   * cloud's lan.json. Absent for manually paired devices.
   */
  keepAliveSeconds?: number;
}

/** An Ayla property-set command, as the AC expects it. */
export interface PropertyCommand {
  properties: {
    property: {
      base_type: string;
      name: string;
      value: number | boolean;
      id: string;
    };
  }[];
}

/** An Ayla "fetch this property" command. */
export interface FetchCommand {
  cmds: {
    cmd: {
      method: 'GET';
      resource: string;
      uri: string;
      data: string;
      cmd_id: number;
    };
  }[];
}

export type CommandPayload = PropertyCommand | FetchCommand | Record<string, never>;

interface QueuedCommand {
  priority: number;
  sequence: number;
  payload: CommandPayload;
  /** Runs when the command is handed to the AC, to optimistically update state. */
  onSent?: () => void;
}

export interface PropertyChange {
  property: string;
  value: PropertyValue;
  previous: PropertyValue;
  changed: boolean;
}

interface DeviceEvents extends Record<string, unknown[]> {
  property: [PropertyChange];
  availability: [boolean];
  /** A command was queued; the notifier should poke the AC. */
  queued: [];
  rekey: [];
}

/** Priorities: user commands jump ahead of background status polls. */
const PRIORITY_COMMAND = 10;
const PRIORITY_STATUS = 100;

/** Properties that must never be routed through t_control_value. */
const CONTROL_VALUE_EXEMPT = new Set(['t_control_value', 't_sleep', 't_swing_angle']);

/** Per-family read map used by the Homey layer. */
const TOPICS: Readonly<Record<DeviceFamily, Readonly<Record<string, string>>>> = {
  ac: {
    envTemp: 'f_temp_in',
    fanSpeed: 't_fan_speed',
    vertiSweep: 't_swing_angle',
    workMode: 't_work_mode',
    power: 't_power',
    swingMode: 't_fan_power',
    temp: 't_temp',
  },
  fgl: {
    fanSpeed: 'fan_speed',
    workMode: 'operation_mode',
    swingMode: 'af_vertical_swing',
    temp: 'adjust_temperature',
    displayTemperature: 'display_temperature',
    outdoorTemperature: 'outdoor_temperature',
  },
  fglb: {
    fanSpeed: 'fan_speed',
    workMode: 'operation_mode',
    temp: 'adjust_temperature',
    displayTemperature: 'display_temperature',
  },
  humidifier: {
    envTemp: 'temp',
    power: 'switch',
  },
};

export class ReadOnlyPropertyError extends Error {
  constructor(property: string) {
    super(`Cannot update read-only property "${property}".`);
    this.name = 'ReadOnlyPropertyError';
  }
}

export class ProtocolDevice extends Emitter<DeviceEvents> {
  readonly config: DeviceConfig;

  readonly family: DeviceFamily;

  readonly schema: PropertySchema;

  readonly topics: Readonly<Record<string, string>>;

  readonly crypto: LanCrypto;

  readonly #properties: Map<string, PropertyValue>;

  readonly #queue: QueuedCommand[] = [];

  #queueSequence = 0;

  #commandSeqNo = 0;

  #updateSeqNo = 0;

  #nextFetchId = 0;

  #available: boolean | null = null;

  constructor(config: DeviceConfig) {
    super();
    this.config = config;
    this.family = familyForModel(config.model);
    this.schema = SCHEMAS[this.family];
    this.topics = TOPICS[this.family];
    this.crypto = new LanCrypto(config.lanipKey, config.lanipKeyId);
    this.#properties = this.schema.defaults();
  }

  get ip(): string {
    return this.config.ip;
  }

  /** Where to POST local_reg. Distinct from `ip`, which identifies inbound requests. */
  get baseUrl(): string {
    const port = this.config.port ?? 80;
    return port === 80 ? `http://${this.config.ip}` : `http://${this.config.ip}:${port}`;
  }

  get mac(): string {
    return this.config.mac;
  }

  get isFahrenheit(): boolean {
    return this.config.tempType === 'F';
  }

  /** Unknown counts as unavailable: nothing has answered for this unit yet. */
  get available(): boolean {
    return this.#available ?? false;
  }

  set available(value: boolean) {
    if (this.#available === value) return;
    this.#available = value;
    this.emit('availability', value);
  }

  get queueSize(): number {
    return this.#queue.length;
  }

  /** True once the unit reported a packed control register. */
  get usesControlValue(): boolean {
    const value = this.get('t_control_value');
    return typeof value === 'number' && value !== 0;
  }

  // --- property store -------------------------------------------------------

  get(property: string): PropertyValue {
    return this.#properties.get(property) ?? null;
  }

  /** Enum properties as their name, e.g. `nameOf('t_work_mode') === 'COOL'`. */
  nameOf(property: string): string | null {
    const field = this.schema.fields.get(property);
    const value = this.get(property);
    if (field?.kind !== 'enum' || typeof value !== 'number') return null;
    return field.enum.nameOr(value, null);
  }

  /**
   * Store a value and notify listeners, including the fan-out when the packed
   * control register changes.
   */
  updateProperty(property: string, raw: PropertyValue): void {
    if (!this.schema.has(property)) return;
    const value = this.schema.quantize(property, raw);
    const previous = this.get(property);
    const changed = value !== previous;
    if (changed) {
      this.#properties.set(property, value);
      if (property === 't_control_value' && typeof value === 'number') {
        this.#fanOutControlValue(value);
      }
    }
    this.emit('property', {
      property,
      value,
      previous,
      changed,
    });
  }

  /** Apply a decrypted `{name, value}` datapoint from the AC. */
  applyDatapoint(name: string, rawValue: unknown): void {
    // The firmware misspells this one.
    const property = name === 'f_votage' ? 'f_voltage' : name;
    if (!this.schema.has(property)) return;
    this.updateProperty(property, this.schema.parse(property, rawValue));
  }

  #fanOutControlValue(packed: number): void {
    for (const [field, property] of Object.entries(control.FIELD_TO_PROPERTY)) {
      if (!this.schema.has(property)) continue;
      this.updateProperty(property, control.get(packed, field as control.ControlField));
    }
  }

  // --- sequence numbers -----------------------------------------------------

  nextCommandSeqNo(): number {
    const seqNo = this.#commandSeqNo;
    this.#commandSeqNo += 1;
    return seqNo;
  }

  /** Reject stale updates, but always accept 0: the AC zeroes its counter now and then. */
  isUpdateValid(seqNo: number): boolean {
    if (this.#updateSeqNo > seqNo && seqNo > 0) return false;
    this.#updateSeqNo = seqNo;
    return true;
  }

  /**
   * A fresh key exchange replaces the ciphers only. Both sequence counters
   * deliberately survive it — they belong to the session, not the key — because
   * a rekey mid-session must not make our next command look stale to the unit.
   */
  updateKey(key: KeyExchange): KeyExchangeReply {
    const reply = this.crypto.update(key);
    this.emit('rekey');
    return reply;
  }

  encrypt(data: unknown): Envelope {
    return this.crypto.encryptAndSign(data);
  }

  decrypt<T>(envelope: Envelope): T {
    return this.crypto.decryptAndValidate<T>(envelope);
  }

  // --- command queue --------------------------------------------------------

  /** Pop the next command; returns an empty payload when idle, like the AC expects. */
  takeCommand(): CommandPayload {
    const next = this.#queue.shift();
    if (!next) return {};
    next.onSent?.();
    return next.payload;
  }

  #enqueue(payload: CommandPayload, priority: number, onSent?: () => void): void {
    this.#queueSequence += 1;
    this.#queue.push({
      priority,
      sequence: this.#queueSequence,
      payload,
      onSent,
    });
    // Stable order: priority first, then FIFO within a priority.
    this.#queue.sort((a, b) => a.priority - b.priority || a.sequence - b.sequence);
    this.emit('queued');
  }

  /**
   * Queue a write. `value` may be an enum name ('COOL'), a raw number, or a
   * boolean; integers are converted from real-world units to wire units.
   *
   * The AC-family special cases run before routing; each resulting sub-command
   * is then individually diverted through t_control_value when the unit uses it.
   */
  queueCommand(property: string, value: string | number | boolean): void {
    if (this.family === 'ac' && property === 't_work_mode') {
      if (String(value).toUpperCase() === 'OFF') {
        // "off" is not a work mode on these units; it is the power property.
        property = 't_power';
        value = 'OFF';
      } else {
        // Turning a mode on implies powering up; the units have no combined command.
        this.#queueRouted('t_power', 'ON');
      }
    }

    this.#queueRouted(property, value);

    // Turbo overrides the comfort settings; keep our state in step.
    if (this.family === 'ac' && property === 't_temp_heatcold' && String(value).toUpperCase() === 'ON') {
      const extras = [
        ['t_fan_speed', 'AUTO'],
        ['t_fan_mute', 'OFF'],
        ['t_sleep', 'STOP'],
        ['t_temp_eight', 'OFF'],
      ] as const;
      for (const [extra, extraValue] of extras) this.#queueRouted(extra, extraValue);
    }
  }

  /** Units driven by the packed register ignore (most) individual properties. */
  #queueRouted(property: string, value: string | number | boolean): void {
    const field = this.schema.field(property);
    if (field.readOnly) throw new ReadOnlyPropertyError(property);

    // The register cannot express everything: the display and the 8 °C mode
    // have no slot in it. Refusing to send them would leave those controls
    // permanently broken on register-driven units, so they go out as plain
    // property writes — which is what the unit's own remote manages.
    if (
      this.usesControlValue
      && !CONTROL_VALUE_EXEMPT.has(property)
      && control.PROPERTY_TO_FIELD[property]
    ) {
      this.#queueViaControlValue(property, value);
      return;
    }
    this.#queueRaw(property, value);
  }

  #queueRaw(property: string, value: string | number | boolean): void {
    const field = this.schema.field(property);
    // Enums travel as their numeric value even where the property declares
    // base_type "boolean". Sending a real boolean there was tried against an
    // AEH-W4E1 and changed nothing: that unit ignores t_backlight over the LAN
    // protocol however it is typed.
    const wire = this.#toWire(field, property, value);
    const payload: PropertyCommand = {
      properties: [{
        property: {
          base_type: field.baseType,
          name: property,
          value: wire,
          id: randomAlphanum(8),
        },
      }],
    };
    this.#enqueue(payload, PRIORITY_COMMAND, () => {
      this.updateProperty(property, wire);
    });
  }

  #queueViaControlValue(property: string, value: string | number | boolean): void {
    const field = control.PROPERTY_TO_FIELD[property];
    if (!field) throw new Error(`Property "${property}" cannot be expressed as a control value.`);

    const current = this.get('t_control_value');
    if (typeof current !== 'number') throw new Error('No control value reported yet.');

    let packed = control.clearChangeFlags(current);
    // Selecting a mode on a powered-down unit has to power it up too.
    if (field === 'workMode' && control.get(packed, 'power') === 0) {
      packed = control.set(packed, 'power', 'ON');
    }
    const numeric = field === 'temp'
      ? this.schema.toWire(property, Number(value))
      : value;
    packed = control.set(packed, field, numeric);
    this.#queueRaw('t_control_value', packed);
  }

  #toWire(field: Field, property: string, value: string | number | boolean): number | boolean {
    switch (field.kind) {
      case 'enum':
        return field.enum.value(value);
      case 'bool':
        // Boolean base types travel as JSON true/false, not 1/0.
        return value === true || value === 1 || String(value).toUpperCase() === 'ON';
      case 'int':
        return this.schema.toWire(property, Number(value));
      case 'float':
        return Number(value);
    }
  }

  /** Ask the AC to report every property it knows, at background priority. */
  queueStatus(): void {
    for (const property of this.schema.names) {
      const payload: FetchCommand = {
        cmds: [{
          cmd: {
            method: 'GET',
            resource: `property.json?name=${property}`,
            uri: '/local_lan/property/datapoint.json',
            data: '',
            cmd_id: this.#nextFetchId,
          },
        }],
      };
      this.#nextFetchId += 1;
      this.#enqueue(payload, PRIORITY_STATUS);
    }
  }
}
