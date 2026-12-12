/**
 * The custom capability definitions, which decide how the device tile looks.
 *
 * Power (`onoff`) is the tile's one toggle. A second toggle would make Homey
 * collapse them into a single "TURNED ON" dropdown, which buries them, so every
 * other switch is a `"button"`: its own control on the tile, the same
 * combination Homey's own `volume_mute` uses (boolean, getable, setable,
 * button). Swing and Turbo are custom rather than the standard `oscillating`
 * and `power_boost`, because a standard capability shown as a button has no
 * icon and an app cannot give it one.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import { repoJson, repoRoot } from './helpers.js';

interface CapabilityDef {
  type: string;
  uiComponent?: string | null;
  getable?: boolean;
  setable?: boolean;
  insights?: boolean;
  title?: Record<string, string>;
  desc?: Record<string, string>;
  values?: { id: string; title: Record<string, string> }[];
  icon?: string;
}

const DIR = '.homeycompose/capabilities';
const names = readdirSync(join(repoRoot(), DIR))
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.replace(/\.json$/, ''));

const defs = new Map(names.map((name) => [name, repoJson<CapabilityDef>(`${DIR}/${name}.json`)]));

/** Every writable switch belongs on the tile, not inside a dropdown. */
const EXPECTED_BUTTONS = [
  'ayla_display',
  'ayla_eco',
  'ayla_eight_heat',
  'ayla_quiet',
  'ayla_sleep_on',
  'ayla_swing',
  'ayla_turbo',
];

const compose = repoJson<{
  capabilities: string[];
  capabilitiesOptions: Record<string, { uiComponent?: string | null }>;
}>('drivers/ayla/driver.compose.json');

describe('custom capability definitions', () => {
  test('there are custom capabilities to check', () => {
    expect(names.length, `found only ${names.join(', ')}`).toBeGreaterThanOrEqual(9);
  });

  test('every custom capability carries the app prefix', () => {
    for (const name of names) {
      expect(name, `${name}: custom capabilities are named ayla_*`).toMatch(/^ayla_[a-z0-9_]+$/);
    }
  });

  test('writable switches render as buttons on the tile', () => {
    for (const name of EXPECTED_BUTTONS) {
      const def = defs.get(name)!;
      expect(def, `missing capability ${name}`).toBeDefined();
      expect(def.type, `${name} should be boolean`).toBe('boolean');
      expect(
        def.uiComponent,
        `${name}: "toggle" hides it inside Homey's collapsed switch dropdown`,
      ).toBe('button');
      // Getable as well as setable, so the button reflects the unit's real state
      // rather than acting as a momentary press.
      expect(def.getable, `${name} must be getable to show its state`).toBe(true);
      expect(def.setable, `${name} must be setable`).toBe(true);
    }
  });

  test('power is the tile toggle', () => {
    expect(compose.capabilitiesOptions.onoff?.uiComponent).toBe('toggle');
  });

  test('power is the only toggle, so Homey never folds switches into a dropdown', () => {
    for (const [name, def] of defs) {
      if (def.type !== 'boolean') continue;
      expect(def.uiComponent, `${name}: a second toggle brings back the "TURNED ON" dropdown`)
        .not.toBe('toggle');
    }
    for (const [name, options] of Object.entries(compose.capabilitiesOptions)) {
      if (name === 'onoff') continue;
      expect(options.uiComponent, `${name}: a second toggle brings back the "TURNED ON" dropdown`)
        .not.toBe('toggle');
    }
    // Standard switches default to a toggle, and as buttons they get no icon.
    for (const name of ['oscillating', 'power_boost']) {
      expect(compose.capabilities, `${name}: use the ayla_ button instead`).not.toContain(name);
    }
  });

  test('enum capabilities stay pickers and declare their values', () => {
    for (const [name, def] of defs) {
      if (def.type !== 'enum') continue;
      expect(def.uiComponent, `${name}: an enum belongs in a picker`).toBe('picker');
      expect(def.values?.length ?? 0, `${name}: a picker needs values`).toBeGreaterThan(0);
      for (const value of def.values ?? []) {
        expect(value.id, `${name}: odd value id "${value.id}"`).toMatch(/^[a-z0-9_]+$/);
        expect(value.title.en, `${name}: value "${value.id}" needs an English title`).toBeTruthy();
      }
    }
  });

  test('each button has its own icon, and the file exists', () => {
    const seen = new Map<string, string>();
    for (const name of EXPECTED_BUTTONS) {
      const icon = defs.get(name)?.icon;
      expect(
        icon,
        `${name}: a button with no icon is indistinguishable from its neighbours`,
      ).toBeTruthy();
      expect(icon!, `${name}: icon must be an app-root path to an SVG`).toMatch(/^\/assets\/.+\.svg$/);
      expect(existsSync(join(repoRoot(), icon!)), `${name}: ${icon} does not exist`).toBe(true);
      const clash = seen.get(icon!);
      expect(clash, `${name} and ${clash} share the icon ${icon}`).toBeUndefined();
      seen.set(icon!, name);
    }
  });

  test('each optional control has a settings switch, and vice versa', () => {
    interface Setting {
      id?: string;
      type: string;
      label?: Record<string, string>;
      children?: Setting[];
      values?: { id: string }[];
    }
    const settings = repoJson<Setting[]>('drivers/ayla/driver.settings.compose.json');
    const group = settings.find((s) => s.label?.en === 'Controls this unit has')!;
    expect(group, 'the optional-controls settings group is missing').toBeDefined();

    for (const child of group.children ?? []) {
      expect(child.label?.en, `${String(child.id)} needs a label`).toBeTruthy();
    }

    // The device maps capability -> setting id; the two must stay in step, or a
    // switch silently controls nothing (or a control cannot be turned off).
    const source = readFileSync(join(repoRoot(), 'drivers/ayla/device.ts'), 'utf8');
    const map = /OPTIONAL_CAPABILITIES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
    const mapped = [...map.matchAll(/(\w+):\s*'([^']+)'/g)].map(([, capability, setting]) => ({
      capability: capability!,
      setting: setting!,
    }));
    expect(mapped.length, 'could not read OPTIONAL_CAPABILITIES from device.ts').toBeGreaterThan(0);

    // The swing axes are settings too, though they map to axes, not capabilities.
    const swingMap = /SWING_SETTINGS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
    const swingSettings = [...swingMap.matchAll(/\w+:\s*'([^']+)'/g)].map(([, setting]) => setting!);
    expect(swingSettings, 'could not read SWING_SETTINGS from device.ts').toHaveLength(2);

    const checkboxes = (group.children ?? []).filter((child) => child.type === 'checkbox');
    // Auto is a mode rather than a capability, so it has no entry in the map.
    const expected = [...mapped.map((entry) => entry.setting), ...swingSettings, 'has_mode_auto'].sort();
    expect(
      checkboxes.map((child) => child.id).sort(),
      'every checkbox must map to a capability and vice versa',
    ).toStrictEqual(expected);

    // Sleep is a three-way choice; each option must name a real capability.
    const sleep = (group.children ?? []).find((child) => child.id === 'sleep_mode')!;
    expect(sleep, 'the sleep_mode dropdown is missing').toBeDefined();
    expect(sleep.type).toBe('dropdown');
    const sleepMap = /SLEEP_CAPABILITY[^=]*=\s*\{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
    const options = [...sleepMap.matchAll(/(\w+):\s*(?:'([^']+)'|null)/g)]
      .map(([, id, capability]) => ({ id: id!, capability }));
    expect(
      (sleep.values ?? []).map((value) => value.id).sort(),
      'sleep_mode options and SLEEP_CAPABILITY must match',
    ).toStrictEqual(options.map((option) => option.id).sort());
    for (const { id, capability } of options) {
      if (capability) {
        expect(names, `sleep "${id}" names unknown ${capability}`).toContain(capability);
      }
    }
    const declared = new Set(
      compose.capabilities,
    );
    for (const { capability } of mapped) {
      expect(
        declared.has(capability),
        `${capability} is optional but the driver never declares it`,
      ).toBe(true);
    }
  });

  test('every custom capability is titled, described and declared by the driver', () => {
    const declared = new Set(compose.capabilities);
    for (const [name, def] of defs) {
      expect(def.title?.en, `${name} needs an English title`).toBeTruthy();
      expect(def.desc?.en, `${name} needs a description — it shows in the Flow editor`).toBeTruthy();
      expect(declared.has(name), `${name} is defined but the driver never uses it`).toBe(true);
    }
  });
});
