import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  {
    files: ['app/*.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['server.mjs', 'tests/unit/*.test.mjs', 'playwright.config.mjs', 'tests/browser/*.pw.mjs'],
    languageOptions: { globals: globals.nodeBuiltin },
  },
  {
    files: ['tests/browser/fake-fp10.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['tests/browser/fixtures.mjs'],
    languageOptions: { globals: { window: 'readonly' } },
  },
  {
    files: ['app/piano.mjs'],
    // Keep existing MIDI error wrapping visible without requiring runtime changes.
    rules: { 'preserve-caught-error': 'warn' },
  },
  {
    files: ['app/settings.mjs'],
    // The setup-name decoder deliberately strips NUL padding from SysEx data.
    rules: { 'no-control-regex': 'off' },
  },
];
