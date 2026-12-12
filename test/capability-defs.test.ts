/**
 * The custom capability definitions, which decide how the device tile looks.
 *
 * `uiComponent: "toggle"` makes Homey collapse several booleans into a single
 * "TURNED ON" dropdown, which buries them. `"button"` puts each one on the tile
 * as its own control — the same combination Homey's own `volume_mute` uses
 * (boolean, getable, setable, button).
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
  'ac_display',
  'ac_eco',
  'ac_eight_heat',
  'ac_quiet',
];

describe('custom capability definitions', () => {
  test('there are custom capabilities to check', () => {
    expect(names.length, `found only ${names.join(', ')}`).toBeGreaterThanOrEqual(7);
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

  test('standard switches are pulled out of the dropdown onto the tile too', () => {
    // Undocumented, but Homey honours `uiComponent` in capabilitiesOptions for
    // system capabilities — confirmed on a live device's `ui.components`.
    const compose = repoJson<{ capabilitiesOptions: Record<string, { uiComponent?: string }> }>(
      'drivers/ayla/driver.compose.json',
    );
    for (const name of ['onoff', 'oscillating', 'power_boost']) {
      expect(
        compose.capabilitiesOptions[name]?.uiComponent,
        `${name}: without "button" it lands in the collapsed "TURNED ON" dropdown`,
      ).toBe('button');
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
      repoJson<{ capabilities: string[] }>('drivers/ayla/driver.compose.json').capabilities,
    );
    for (const { capability } of mapped) {
      expect(
        declared.has(capability),
        `${capability} is optional but the driver never declares it`,
      ).toBe(true);
    }
  });

  test('every custom capability is titled, described and declared by the driver', () => {
    const compose = repoJson<{ capabilities: string[] }>('drivers/ayla/driver.compose.json');
    const declared = new Set(compose.capabilities);
    for (const [name, def] of defs) {
      expect(def.title?.en, `${name} needs an English title`).toBeTruthy();
      expect(def.desc?.en, `${name} needs a description — it shows in the Flow editor`).toBeTruthy();
      expect(declared.has(name), `${name} is defined but the driver never uses it`).toBe(true);
    }
  });
});
