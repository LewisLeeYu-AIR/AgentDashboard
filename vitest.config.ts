import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['core/**/*.test.ts', 'renderer/**/*.test.ts', 'shell/**/*.test.ts', 'scripts/**/*.test.mjs', 'tools/**/*.test.mjs'],
  },
});
