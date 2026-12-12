/**
 * Static checks on the pairing views.
 *
 * These files never run under `pnpm test` and `homey app validate` does not
 * execute them, so nothing else notices when they break. Two real defects hid
 * here: the legacy `Homey.emit(event, data, callback)` form, whose callback the
 * modern frontend silently ignores (leaving an empty dropdown and no error),
 * and doing async work before `Homey.ready()`, which can leave a view's buttons
 * unwired if anything throws on the way.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import { repoJson, repoRoot } from './helpers.js';

const PAIR_DIR = join(repoRoot(), 'drivers/ayla/pair');
const views = readdirSync(PAIR_DIR).filter((name) => name.endsWith('.html'));
const source = (name: string) => readFileSync(join(PAIR_DIR, name), 'utf8');

describe('the pairing views', () => {
  test('there are pairing views to check', () => {
    expect(views.length, `expected the pair views, found ${views.join(', ')}`).toBeGreaterThanOrEqual(3);
  });

  test('Homey.emit is always awaited, never given a callback', () => {
    for (const view of views) {
      const html = source(view);
      // A third argument to emit is the dead callback form.
      expect(
        /Homey\.emit\([^)]*,[^)]*,\s*(\(|function)/.test(html),
        `${view}: Homey.emit must not be called with a callback — the promise is the result`,
      ).toBe(false);
      // Results must be awaited; the fire-and-forget diagnostic ping need not be.
      for (const match of html.matchAll(/(.{12})[Hh]omey\.emit\('([^']+)'/g)) {
        if (match[2] === 'view_log') continue;
        expect(match[1]!, `${view}: Homey.emit('${match[2]}') must be awaited`).toMatch(/await\s*$/);
      }
    }
  });

  test('each view boots on either entry point, exactly once', () => {
    for (const view of views) {
      const html = source(view);
      // Athom's docs show both conventions — inline against a global Homey, and
      // onHomeyReady(Homey). Which one a client uses is not ours to assume, and a
      // view whose script never runs still *looks* right, because data-i18n
      // fills the text. So support both and guard against double-initialising.
      expect(html, `${view}: must accept the onHomeyReady entry point`)
        .toContain('window.onHomeyReady');
      expect(html, `${view}: must also cope with being run inline against a global Homey`)
        .toContain("typeof Homey === 'undefined'");
      expect(html, `${view}: must not initialise twice`).toContain('if (started');
      expect(html, `${view}: must report its boot path to the app log`).toContain('view_log');
    }
  });

  test('the wiring step is synchronous, so controls are live before any I/O', () => {
    for (const view of views) {
      const html = source(view);
      expect(html, `${view}: needs a setupView(Homey)`).toContain('function setupView(');
      expect(
        /async\s+function\s+setupView/.test(html),
        `${view}: setupView must not be async — load data from a separate function`,
      ).toBe(false);
      // Nothing that can throw may precede the listeners inside setupView.
      const body = /function setupView\([^)]*\)\s*\{([\s\S]*?)\n {2}\}/.exec(html)?.[1] ?? '';
      const firstListener = body.indexOf('addEventListener');
      if (firstListener === -1) continue;
      const calls = [...body.slice(0, firstListener).matchAll(/Homey\.(\w+)\(/g)].map((m) => m[1]!);
      expect(
        calls,
        `${view}: Homey.${calls.join('/')} runs before the controls are wired; if it throws the view goes dead`,
      ).toStrictEqual([]);
    }
  });

  test('every data-i18n key exists in the locale file', () => {
    const locale = repoJson<Record<string, unknown>>('locales/en.json');
    const lookup = (path: string): unknown =>
      path.split('.').reduce<unknown>(
        (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
        locale,
      );

    for (const view of views) {
      for (const match of source(view).matchAll(/data-i18n="([^"]+)"/g)) {
        const key = match[1]!;
        expect(typeof lookup(key), `${view}: missing locale key "${key}"`).toBe('string');
      }
    }
  });

  test('each view referenced by the pair flow exists, and vice versa', () => {
    const compose = repoJson<{ pair: { id: string; template?: string }[] }>(
      'drivers/ayla/driver.compose.json',
    );
    const custom = compose.pair.filter((step) => !step.template).map((step) => step.id);
    for (const id of custom) {
      expect(views, `pair step "${id}" has no ${id}.html`).toContain(`${id}.html`);
    }
    for (const view of views) {
      const id = view.replace(/\.html$/, '');
      expect(custom, `${view} is not referenced by driver.compose.json`).toContain(id);
    }
  });
});
