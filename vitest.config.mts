import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts', 'chat-core/**/*.spec.ts'],
    // Several specs start child processes, which takes seconds on a loaded computer.
    testTimeout: 30_000,
  },
});
