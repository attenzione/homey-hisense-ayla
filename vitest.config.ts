import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    /**
     * `#lib/*`, `#drivers/*` and `#app` are Node subpath imports that resolve to
     * the compiled JavaScript (see package.json "imports"). Vitest loads the
     * TypeScript sources instead, so the same specifiers — .js extension and
     * all — have to land on the .ts files. Without this the tests would need a
     * build step.
     */
    alias: [
      { find: /^#lib\/(.*)\.js$/, replacement: `${source('./lib/')}$1.ts` },
      { find: /^#drivers\/(.*)\.js$/, replacement: `${source('./drivers/')}$1.ts` },
      { find: '#app', replacement: source('./app.ts') },
    ],
  },
  test: {
    // Only the sources: .homeybuild/ carries a compiled copy of everything.
    include: ['test/**/*.test.ts'],
    // The keep-alive and simulator tests wait on real sockets and real timers.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
