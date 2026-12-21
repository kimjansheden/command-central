import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    'node_modules/**',
    '.claude-plugin/types/**',
    'tsconfig.json',
    'dist/**',
    '.sites-runtime/**',
    // The Android project is Java and Gradle; its web assets are copies of dist.
    'mobile/android/**',
    'mobile/release/**',
  ]),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: './tsconfig.backend.json',
        tsconfigRootDir: import.meta.dirname,
      },
      globals: globals.node,
    },
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: ['web/**/*.ts'],
    languageOptions: {
      parserOptions: { project: './tsconfig.web.json' },
      globals: globals.browser,
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['electron/preload.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Claude's JSX is checked against its own declarations, outside Node's program.
    files: ['hooks/**/*.{ts,tsx}', 'types/**/*.ts', 'tests/**/*.tsx'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      parserOptions: { project: false },
      globals: { h: 'readonly', Fragment: 'readonly', crypto: 'readonly' },
    },
  },
  prettier,
  {
    files: ['tests/*.e2e.mjs', 'tests/client.perf.mjs'],
    languageOptions: { globals: globals.browser },
  },
]);
