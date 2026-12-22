import Homey from 'homey';

import type HisenseAylaApp from '#app';
import { type DeviceConfig, type PropertyChange, ProtocolDevice } from '#lib/device.js';
import { isUnitAddress } from '#lib/ip.js';
import { FAULT_LABELS, FAULT_PROPERTIES, type PropertyValue } from '#lib/properties.js';
import {
  type Binding,
  BINDINGS,
  FAN,
  type FanSpec,
  fanValues,
  type MappingContext,
  modeIdFor,
  readSwing,
  SWING_AXES,
  type SwingAxes,
  type SwingDirection,
  WORK_MODES,
  writeSwing,
} from './capabilities.js';

/**
 * Controls whose presence varies between models of the same family, mapped to
 * the setting that switches each one off. Confirmed necessary on a
 * Smart-1-110-eu, which has no louvre angle at all and ignores both the display
 * and the 8 °C mode over LAN however they are encoded.
 */
const OPTIONAL_CAPABILITIES: Readonly<Record<string, string>> = {
  ayla_swing_angle: 'has_swing_angle',
  ayla_quiet: 'has_quiet',
  ayla_eco: 'has_eco',
  ayla_turbo: 'has_turbo',
  ayla_display: 'has_display',
  ayla_eight_heat: 'has_eight_heat',
  measure_humidity: 'has_humidity',
};

/**
 * The louvre axes the unit has. Not capabilities of their own: one axis gives
 * `ayla_swing`, both add `swing_mode` to pick between them.
 */
const SWING_SETTINGS: Readonly<Record<keyof SwingAxes, string>> = {
  vertical: 'has_swing_vertical',
  horizontal: 'has_swing_horizontal',
};

/** Sleep is three-way: four profiles, one button, or absent. */
const SLEEP_CAPABILITY: Readonly<Record<string, string | null>> = {
  modes: 'ayla_sleep',
  toggle: 'ayla_sleep_on',
  none: null,
};

/** Every setting that changes which controls exist, rather than how we connect. */
const CONTROL_SETTINGS = [
  ...Object.values(OPTIONAL_CAPABILITIES),
  ...Object.values(SWING_SETTINGS),
  'sleep_mode',
  'has_mode_auto',
];

interface DeviceStore {
  lanipKey: string;
  lanipKeyId: number;
  model: string;
  appCode: string;
  dsn?: string;
  keepAlive?: number;
}

/**
 * One paired air conditioner.
 *
 * Owns a ProtocolDevice and does nothing but translate: protocol property
 * changes become capability values, capability writes become queued commands.
 */
export default class AylaDevice extends Homey.Device {
  #protocol!: ProtocolDevice;

  #bindings: Binding[] = [];

  #unsubscribes: (() => void)[] = [];

  get protocol(): ProtocolDevice {
    return this.#protocol;
  }

  override async onInit(): Promise<void> {
    this.#protocol = new ProtocolDevice(this.#config());
    this.#bindings = BINDINGS[this.#protocol.family];

    if (this.#protocol.family === 'humidifier') {
      await this.setUnavailable(this.homey.__('device.humidifier_unsupported'));
      return;
    }

    await this.#syncCapabilities();
    this.#registerCapabilityListeners();
    this.#connect();

    const { model, ip, tempType } = this.#protocol.config;
    this.log(`Ready: ${model} (${this.#protocol.family}) at ${ip}, °${tempType}`);
  }

  override async onUninit(): Promise<void> {
    this.#disconnect();
  }

  override onDeleted(): void {
    this.#disconnect();
  }

  /** Attach the protocol device to the shared LAN endpoint and keep-alive loop. */
  #connect(): void {
    this.#unsubscribes = [
      this.#protocol.on('property', (change) => void this.#onProperty(change)),
      this.#protocol.on('availability', (available) => void this.#onAvailability(available)),
    ];
    this.#app().controller.add(this.#protocol);
    // We know nothing until the unit reports in.
    this.setUnavailable(this.homey.__('device.waiting')).catch((err: unknown) => this.error(err));
  }

  #disconnect(): void {
    for (const unsubscribe of this.#unsubscribes) unsubscribe();
    this.#unsubscribes = [];
    if (this.#protocol) this.#app().controller.remove(this.#protocol);
  }

  /**
   * The driver manifest declares the superset of capabilities; trim it to what
   * this unit actually has.
   *
   * Two things narrow it. The property table rules out whatever the family
   * cannot speak at all — no Fujitsu unit has a louvre angle. Beyond that,
   * models within a family differ and the protocol never says how: an
   * unsupported property is simply ignored, indistinguishable from one that
   * worked. So the remaining optional controls are the owner's call, via
   * settings.
   */
  async #syncCapabilities(): Promise<void> {
    const supported = new Set(['onoff', 'thermostat_mode']);
    for (const binding of this.#bindings) supported.add(binding.capability);
    if (this.#fan) {
      supported.add('fan_mode');
    }
    const axes = this.#swingAxes();
    if (axes.length > 0) supported.add('ayla_swing');
    if (axes.length > 1) supported.add('swing_mode');
    if (FAULT_PROPERTIES.some((property) => this.#protocol.schema.has(property))) {
      supported.add('alarm_problem');
    }
    for (const [capability, setting] of Object.entries(OPTIONAL_CAPABILITIES)) {
      if (this.getSetting(setting) === false) supported.delete(capability);
    }

    // Keep only the chosen shape of the sleep control.
    const chosen = SLEEP_CAPABILITY[String(this.getSetting('sleep_mode') ?? 'modes')] ?? null;
    for (const capability of Object.values(SLEEP_CAPABILITY)) {
      if (capability && capability !== chosen) supported.delete(capability);
    }
    if (chosen) supported.add(chosen);
    const removed: string[] = [];
    const added: string[] = [];
    for (const capability of this.getCapabilities()) {
      if (supported.has(capability)) continue;
      await this.removeCapability(capability).catch((err: unknown) => this.error(err));
      removed.push(capability);
    }
    for (const capability of supported) {
      if (this.hasCapability(capability)) continue;
      await this.addCapability(capability).catch((err: unknown) => this.error(err));
      added.push(capability);
    }
    if (removed.length > 0) this.log(`Capabilities this model lacks, removed: ${removed.join(', ')}`);
    if (added.length > 0) this.log(`Capabilities added: ${added.join(', ')}`);
    await this.#syncPickers();
  }

  /**
   * Trim the widened pickers to the values this unit really has.
   *
   * `thermostat_mode` is widened to six modes, but not every unit implements
   * Auto/Smart — one that does not quietly cools instead, so offering it is
   * worse than hiding it. `fan_mode` is widened to the speeds of the largest
   * family; Fujitsu units have one speed fewer.
   */
  async #syncPickers(): Promise<void> {
    const hasAuto = this.getSetting('has_mode_auto') !== false;
    await this.#trimPicker('thermostat_mode', (id) => id !== 'auto' || hasAuto);
    const fan = this.#fan;
    if (fan) {
      const speeds = fanValues(fan);
      await this.#trimPicker('fan_mode', (id) => speeds.includes(id));
    }
  }

  /**
   * The full list comes from the driver manifest, not from the device's own
   * options: those are what an earlier trim, or an earlier app version, left
   * behind, so a value could never come back from them.
   */
  async #trimPicker(capability: string, keep: (id: string) => boolean): Promise<void> {
    if (!this.hasCapability(capability)) return;
    interface PickerOptions {
      values?: { id: string }[];
    }
    const manifest = this.driver.manifest.capabilitiesOptions as Record<string, PickerOptions> | undefined;
    const all = manifest?.[capability]?.values ?? [];
    if (all.length === 0) return;

    const options = (this.getCapabilityOptions(capability) ?? {}) as PickerOptions;
    const wanted = all.filter((value) => keep(value.id));
    const current = (options.values ?? []).map((value) => value.id).join();
    if (current === wanted.map((value) => value.id).join()) return;

    await this.setCapabilityOptions(capability, { ...options, values: wanted })
      .catch((err: unknown) => this.error(err));
    this.log(`${capability} picker: ${wanted.map((value) => value.id).join(', ')}`);
  }

  /**
   * Settings that change how we reach the unit require a fresh protocol device:
   * the LAN endpoint dispatches by source IP and the crypto session is bound to
   * the address it was negotiated on. Toggling which controls the unit has only
   * needs the capability list rebuilt.
   */
  override async onSettings({ newSettings, changedKeys }: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<void> {
    // Throwing makes Homey discard the change and show the message.
    if (changedKeys.includes('ip') && !isUnitAddress(newSettings.ip)) {
      throw new Error(this.homey.__('pair.bad_ip'));
    }

    // Homey applies the new settings after this handler resolves, so both
    // branches have to read them on a timer rather than right now.
    if (changedKeys.some((key) => CONTROL_SETTINGS.includes(key))) {
      this.homey.setTimeout(() => {
        this.#syncCapabilities()
          .then(() => this.#registerCapabilityListeners())
          .catch((err: unknown) => this.error(err));
      }, 500);
    }

    if (!changedKeys.some((key) => ['ip', 'port', 'temp_type'].includes(key))) return;
    this.homey.setTimeout(() => {
      this.#disconnect();
      this.#protocol = new ProtocolDevice(this.#config());
      this.#connect();
    }, 500);
  }

  #app(): HisenseAylaApp {
    return this.homey.app as HisenseAylaApp;
  }

  #config(): DeviceConfig {
    const store = this.getStore() as DeviceStore;
    const settings = this.getSettings() as { ip: string; port?: number; temp_type?: 'C' | 'F' };
    return {
      name: this.getName(),
      app: store.appCode,
      model: store.model,
      ip: settings.ip,
      port: settings.port ?? 80,
      mac: (this.getData() as { id: string }).id,
      lanipKey: store.lanipKey,
      lanipKeyId: store.lanipKeyId,
      tempType: settings.temp_type ?? 'C',
      dsn: store.dsn,
      keepAliveSeconds: store.keepAlive,
    };
  }

  get #context(): MappingContext {
    return { isFahrenheit: this.#protocol.isFahrenheit };
  }

  get #fan(): FanSpec | undefined {
    return FAN[this.#protocol.family];
  }

  /** The axes this family can swing and the owner has not switched off. */
  #swingAxes(): [keyof SwingAxes, string][] {
    const axes = SWING_AXES[this.#protocol.family];
    return (['vertical', 'horizontal'] as const).flatMap((axis): [keyof SwingAxes, string][] => {
      const property = axes[axis];
      return property && this.getSetting(SWING_SETTINGS[axis]) !== false ? [[axis, property]] : [];
    });
  }

  // --- protocol -> Homey ----------------------------------------------------

  async #onAvailability(available: boolean): Promise<void> {
    this.log(available ? 'Unit is reachable' : 'Unit stopped responding');
    if (available) {
      await this.setAvailable().catch((err: unknown) => this.error(err));
      return;
    }
    await this.setUnavailable(this.homey.__('device.unreachable')).catch((err: unknown) => this.error(err));
  }

  /**
   * Handles every report, changed or not. The property store starts from the
   * schema defaults, so a unit that reports a default (fan auto, eco off) on a
   * freshly paired device is "unchanged" — and skipping it would leave that
   * capability empty for good. `#set` drops no-op writes anyway.
   */
  async #onProperty(change: PropertyChange): Promise<void> {
    const { property, value, previous } = change;

    // Power and mode are one picker in Homey and two properties on the wire.
    if (property === 't_power' || property === this.#protocol.topics.workMode) {
      await this.#syncMode();
      return;
    }

    if (FAULT_PROPERTIES.includes(property)) {
      await this.#onFault(property, value, previous);
      return;
    }

    if (property === this.#fan?.property) {
      await this.#syncFan();
      return;
    }

    if (Object.values(SWING_AXES[this.#protocol.family]).includes(property)) {
      await this.#syncSwing();
      return;
    }

    // More than one capability can read the same property — sleep is exposed
    // either as four profiles or as a single button, and #set skips whichever
    // one this device does not have.
    for (const binding of this.#bindings.filter((entry) => entry.property === property)) {
      const capabilityValue = binding.read(value, this.#context);
      if (capabilityValue === undefined) continue;
      await this.#set(binding.capability, capabilityValue);
    }
  }

  /**
   * Mirrors the unit's power + mode onto `onoff` and `thermostat_mode`.
   *
   * `thermostat_mode` is the system capability, widened to six values through
   * capabilitiesOptions: air conditioners also have dry and fan-only, which a
   * plain thermostat does not.
   */
  async #syncMode(): Promise<void> {
    const on = this.#isOn();
    await this.#set('onoff', on);

    const workModeProperty = this.#protocol.topics.workMode;
    if (!workModeProperty) return;
    if (!on) {
      await this.#set('thermostat_mode', 'off');
      return;
    }
    const name = this.#protocol.nameOf(workModeProperty);
    const mode = name ? modeIdFor(this.#protocol.family, name) : undefined;
    if (mode) await this.#set('thermostat_mode', mode);
  }

  /** Mirrors the two axis switches onto `ayla_swing` and `swing_mode`. */
  async #syncSwing(): Promise<void> {
    const axes = SWING_AXES[this.#protocol.family];
    const isOn = (property: string | undefined): boolean => {
      if (!property) return false;
      const value = this.#protocol.get(property);
      return value === true || value === 1;
    };
    const { on, direction } = readSwing(isOn(axes.vertical), isOn(axes.horizontal));
    await this.#set('ayla_swing', on);
    if (direction) await this.#set('swing_mode', direction);
  }

  /**
   * Mirrors the speed enum onto the `fan_mode` picker, and fires the app's
   * named-speed trigger: the standard card only offers the stock values.
   */
  async #syncFan(): Promise<void> {
    const fan = this.#fan;
    if (!fan) return;
    const id = fan.codec.read(this.#protocol.get(fan.property));
    if (id === undefined || !fanValues(fan).includes(id)) return;

    const previous = this.currentFanSpeedId();
    await this.#set('fan_mode', id);
    if (id !== previous) await this.#trigger('fan_speed_changed', { speed: id });
  }

  /** Fujitsu units have no power property; OFF is a value of the mode enum. */
  #isOn(): boolean {
    const powerProperty = this.#protocol.topics.power;
    if (powerProperty) return this.#protocol.get(powerProperty) === 1;
    const workModeProperty = this.#protocol.topics.workMode;
    if (workModeProperty) return this.#protocol.nameOf(workModeProperty) !== 'OFF';
    return true;
  }

  async #onFault(property: string, value: PropertyValue, previous: PropertyValue): Promise<void> {
    const active = value === true || value === 1;
    const wasActive = previous === true || previous === 1;
    if (active !== wasActive) {
      const tokens = {
        fault: FAULT_LABELS[property] ?? property,
        fault_id: property,
      };
      const card = active ? 'fault_detected' : 'fault_cleared';
      await this.homey.flow.getDeviceTriggerCard(card).trigger(this, tokens).catch((err: unknown) => this.error(err));
    }
    await this.#set('alarm_problem', this.hasAnyFault());
  }

  hasAnyFault(): boolean {
    return FAULT_PROPERTIES.some((property) => {
      const value = this.#protocol.get(property);
      return value === true || value === 1;
    });
  }

  async #set(capability: string, value: unknown): Promise<void> {
    if (!this.hasCapability(capability)) return;
    if (this.getCapabilityValue(capability) === value) return;
    await this.setCapabilityValue(capability, value as never).catch((err: unknown) => this.error(err));
    await this.#triggerFor(capability, value);
  }

  /**
   * Fires the app's own mode Flow trigger. The system cards generated for
   * `thermostat_mode` only know the four stock values, so the app ships cards
   * covering dry and fan-only too.
   */
  async #triggerFor(capability: string, value: unknown): Promise<void> {
    if (capability !== 'thermostat_mode') return;
    await this.#trigger('work_mode_changed', { mode: value });
  }

  async #trigger(card: string, state: Record<string, unknown>): Promise<void> {
    await this.homey.flow.getDeviceTriggerCard(card)
      .trigger(this, {}, state)
      .catch((err: unknown) => this.error(err));
  }

  // --- Homey -> protocol ----------------------------------------------------

  #registerCapabilityListeners(): void {
    this.#onCapability('onoff', (value: boolean) => {
      // Fujitsu units power on/off through the mode enum's ON/OFF values.
      const property = this.#protocol.topics.power ?? this.#protocol.topics.workMode;
      if (!property) throw new Error(this.homey.__('device.no_power'));
      this.#protocol.queueCommand(property, value ? 'ON' : 'OFF');
    });

    this.#onCapability('thermostat_mode', (value: string) => this.setWorkMode(value));

    if (this.#fan && this.hasCapability('fan_mode')) {
      this.#onCapability('fan_mode', (value: string) => this.setFanSpeed(value));
    }

    if (this.hasCapability('ayla_swing')) {
      this.#onCapability('ayla_swing', (value: boolean) => this.#applySwing(value, this.#swingDirection()));
    }
    if (this.hasCapability('swing_mode')) {
      // Picking a direction means swinging that way, so it also switches swing on.
      this.#onCapability('swing_mode', (value: SwingDirection) => this.#applySwing(true, value));
    }

    for (const binding of this.#bindings) {
      if (!binding.write || !this.hasCapability(binding.capability)) continue;
      this.#onCapability(binding.capability, (value: unknown) => {
        this.#protocol.queueCommand(binding.property, binding.write!(value, this.#context));
      });
    }
  }

  /**
   * Register a capability listener that logs whatever goes wrong. Homey shows a
   * rejection to the user but never writes it down, which makes a failing
   * control invisible in the app log — exactly the case that hid the display
   * and 8 °C buttons failing on register-driven units.
   */
  #onCapability<T>(capability: string, run: (value: T) => unknown): void {
    this.registerCapabilityListener(capability, async (value: unknown) => {
      try {
        await run(value as T);
      } catch (err) {
        this.error(`Setting ${capability} to ${JSON.stringify(value)} failed:`, err);
        throw err;
      }
    });
  }

  /**
   * Flow action: set the sleep profile.
   *
   * Writes the property directly rather than going through a capability, so the
   * card keeps working whichever shape the owner chose — four profiles, a single
   * button, or the control hidden entirely.
   */
  async setSleep(mode: string): Promise<void> {
    const property = 't_sleep';
    if (!this.#protocol.schema.has(property)) {
      throw new Error(this.homey.__('device.unsupported_capability', { capability: 'sleep' }));
    }
    this.#protocol.queueCommand(property, mode.toUpperCase());
  }

  /** Also used by the Flow action card. */
  async setWorkMode(mode: string): Promise<void> {
    const workModeProperty = this.#protocol.topics.workMode;
    const powerProperty = this.#protocol.topics.power;

    if (mode === 'off') {
      // queueCommand translates an "off" work mode into a power command, but
      // families without a work mode (or without power) need the direct route.
      if (workModeProperty) this.#protocol.queueCommand(workModeProperty, 'OFF');
      else if (powerProperty) this.#protocol.queueCommand(powerProperty, 'OFF');
      return;
    }

    const name = WORK_MODES[this.#protocol.family][mode];
    if (!name) throw new Error(this.homey.__('device.unsupported_mode', { mode }));
    if (!workModeProperty) throw new Error(this.homey.__('device.no_mode'));
    this.#protocol.queueCommand(workModeProperty, name);
  }

  /** Flow action: set fan speed, louvre angle, sleep mode, ... */
  async setEnumCapability(capability: string, value: string): Promise<void> {
    this.#writeBinding(capability, value);
  }

  /** Flow action: switch turbo on or off. */
  async setTurbo(on: boolean): Promise<void> {
    this.#writeBinding('ayla_turbo', on);
  }

  #writeBinding(capability: string, value: unknown): void {
    const binding = this.#bindings.find((entry) => entry.capability === capability);
    if (!binding?.write) throw new Error(this.homey.__('device.unsupported_capability', { capability }));
    this.#protocol.queueCommand(binding.property, binding.write(value, this.#context));
  }

  /** Flow action: set a named fan speed, or auto. */
  async setFanSpeed(id: string): Promise<void> {
    const fan = this.#fan;
    if (!fan) throw new Error(this.homey.__('device.unsupported_capability', { capability: 'fan_mode' }));
    if (!fanValues(fan).includes(id)) {
      throw new Error(this.homey.__('device.unsupported_capability', { capability: `fan speed ${id}` }));
    }
    this.#protocol.queueCommand(fan.property, fan.codec.write(id));
  }

  /** Flow action: off / vertical / horizontal / both, in one card. */
  async setSwing(swing: 'off' | SwingDirection): Promise<void> {
    await this.#applySwing(swing !== 'off', swing === 'off' ? this.#swingDirection() : swing);
  }

  /** Single-axis units have no `swing_mode`; "both" then means that one axis. */
  #swingDirection(): SwingDirection {
    return (this.getCapabilityValue('swing_mode') as SwingDirection | null) ?? 'both';
  }

  async #applySwing(on: boolean, direction: SwingDirection): Promise<void> {
    const axes = this.#swingAxes();
    if (axes.length === 0) {
      throw new Error(this.homey.__('device.unsupported_capability', { capability: 'swing' }));
    }
    const wanted = writeSwing(on, direction);
    for (const [axis, property] of axes) this.#protocol.queueCommand(property, wanted[axis] ? 'ON' : 'OFF');
  }

  /** Flow action: ask the unit to re-report everything. */
  async refreshState(): Promise<void> {
    this.#protocol.queueStatus();
  }

  currentModeId(): string {
    return (this.getCapabilityValue('thermostat_mode') as string) ?? 'off';
  }

  currentFanSpeedId(): string {
    return (this.getCapabilityValue('fan_mode') as string | null) ?? 'auto';
  }
}
