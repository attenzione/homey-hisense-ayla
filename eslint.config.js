import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import homeyApp from 'eslint-plugin-homey-app';

export default tseslint.config(
  {
    ignores: [
      'node_modules/',
      // Build output and local-only material both live in dot-directories.
      '**/.*/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // The dev tsconfig covers every TypeScript file, tests and tools included.
        project: './tsconfig.dev.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // A dropped promise in a Homey app is a silent failure; make it loud.
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // Intentional no-op functions (silentLogger) are fine.
      '@typescript-eslint/no-empty-function': 'off',
      // `'' || fallback` is deliberate for user-typed strings.
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true } }],
      // Homey's SDK types its handlers as promise-returning even when the body
      // is synchronous; requiring an await in each would only add noise.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // Athom's Homey rules, where a Homey context actually exists. lib/ stays
    // Homey-agnostic on purpose (its timers are cleared and unref()d).
    files: ['app.ts', 'drivers/**/*.ts'],
    plugins: { 'homey-app': homeyApp },
    rules: {
      'homey-app/global-timers': 'error',
      'homey-app/homey-log': 'error',
    },
  },
  {
    // This config is not part of any tsconfig.
    files: ['eslint.config.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
