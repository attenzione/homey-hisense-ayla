/**
 * Store assets, checked without any image tooling.
 *
 * Homey composites `icon.svg` as a monochrome mask, so stroke-only artwork
 * disappears entirely — the app showed a bare brandColor circle and the driver
 * tile came out blank. `homey app validate` accepts such an icon happily, so
 * this is the only place that notices.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import { repoRoot } from './helpers.js';

const ICONS = [
  'assets/icon.svg',
  'drivers/ayla/assets/icon.svg',
  ...readdirSync(join(repoRoot(), 'assets/capabilities'))
    .filter((file) => file.endsWith('.svg'))
    .map((file) => `assets/capabilities/${file}`),
];

/** Width and height straight out of the PNG IHDR chunk. */
function pngSize(path: string): { width: number; height: number } {
  const header = readFileSync(path).subarray(0, 24);
  expect(header.subarray(1, 4).toString('ascii'), `${path} is not a PNG`).toBe('PNG');
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

const REQUIRED_PNGS: Record<string, [number, number]> = {
  'assets/images/small.png': [250, 175],
  'assets/images/large.png': [500, 350],
  'assets/images/xlarge.png': [1000, 700],
  'drivers/ayla/assets/images/small.png': [75, 75],
  'drivers/ayla/assets/images/large.png': [500, 500],
  'drivers/ayla/assets/images/xlarge.png': [1000, 1000],
};

describe('store assets', () => {
  test('the store PNGs exist at exactly the sizes Homey requires', () => {
    for (const [relative, [width, height]] of Object.entries(REQUIRED_PNGS)) {
      const path = join(repoRoot(), relative);
      expect(existsSync(path), `missing ${relative}`).toBe(true);
      expect(pngSize(path), `${relative} must be ${width}x${height}`).toStrictEqual({ width, height });
    }
  });

  test('icons are filled, not stroked, so they survive being used as a mask', () => {
    for (const relative of ICONS) {
      const path = join(repoRoot(), relative);
      expect(existsSync(path), `missing ${relative}`).toBe(true);
      const svg = readFileSync(path, 'utf8');

      expect(
        /fill\s*=\s*"none"/.test(svg),
        `${relative}: fill="none" means the mask renders empty — use filled geometry`,
      ).toBe(false);
      expect(
        /\bstroke\s*=\s*"(?!none)/.test(svg),
        `${relative}: strokes do not survive masking reliably — convert them to fills`,
      ).toBe(false);
      expect(svg, `${relative}: needs an actual fill colour`).toMatch(/fill\s*=\s*"(#|currentColor)/);
    }
  });

  test('the app and driver icons differ and use the full canvas Homey asks for', () => {
    const [app, driver] = ['assets/icon.svg', 'drivers/ayla/assets/icon.svg']
      .map((relative) => readFileSync(join(repoRoot(), relative), 'utf8'));
    // Certification rejects a driver icon that repeats the app icon (guideline 1.6).
    expect(driver).not.toBe(app);
    for (const svg of [app, driver]) expect(svg).toContain('viewBox="0 0 960 960"');
  });

  test('icons are square, which is what Homey scales them as', () => {
    for (const relative of ICONS) {
      const svg = readFileSync(join(repoRoot(), relative), 'utf8');
      const viewBox = /viewBox\s*=\s*"([^"]+)"/.exec(svg);
      expect(viewBox, `${relative}: needs a viewBox`).not.toBeNull();
      // viewBox is "min-x min-y width height".
      const [, , width, height] = viewBox![1]!.trim().split(/[\s,]+/).map(Number);
      expect(width, `${relative}: viewBox must be square, got ${width}x${height}`).toBe(height);
    }
  });
});
