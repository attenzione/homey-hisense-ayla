import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

/**
 * Vitest runs the TypeScript sources in place, so the repository root is simply
 * the parent of this directory — no walking up out of a build directory.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function repoRoot(): string {
  return ROOT;
}

export function fixturesDir(): string {
  return join(ROOT, 'test', 'fixtures');
}

export function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(fixturesDir(), name), 'utf8')) as T;
}

export function repoJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8')) as T;
}

/**
 * Resolves once `predicate` holds, or rejects after `timeoutMs`. Built on
 * `vi.waitFor`, which re-runs the callback until it stops throwing and then
 * re-raises the last failure — hence the message describing what we waited for.
 */
export async function waitFor(
  predicate: () => boolean,
  { timeoutMs = 2_000, intervalMs = 10, message = 'condition' } = {},
): Promise<void> {
  await vi.waitFor(
    () => {
      if (!predicate()) throw new Error(`Timed out waiting for ${message}.`);
    },
    { timeout: timeoutMs, interval: intervalMs },
  );
}
