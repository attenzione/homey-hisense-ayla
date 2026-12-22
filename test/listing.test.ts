/**
 * The App Store texts, held to the rules certification rejects on.
 *
 * `homey app validate` accepts any description and readme, so nothing else
 * notices before a reviewer does.
 * https://apps.developer.homey.app/app-store/guidelines
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import { repoJson, repoRoot } from './helpers.js';

const { description } = repoJson<{ description: { en: string } }>('.homeycompose/app.json');
const readme = readFileSync(join(repoRoot(), 'README.txt'), 'utf8').trim();

describe('the App Store listing', () => {
  test('the description is a tagline, not a statement of what the app adds', () => {
    expect(description.en).not.toMatch(/\n/);
    expect(description.en.length).toBeLessThanOrEqual(80);
    expect(description.en).not.toMatch(/^(adds?|controls?|integrates?|supports?)\b/i);
    expect(description.en).not.toMatch(/homey/i);
  });

  test('the readme is at most two plain paragraphs that do not repeat the description', () => {
    expect(readme.split(/\n\s*\n/).length).toBeLessThanOrEqual(2);
    expect(readme).not.toMatch(/https?:|www\./);
    expect(readme).not.toContain(description.en);
  });
});
