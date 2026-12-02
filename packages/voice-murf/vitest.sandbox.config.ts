import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.sandbox.spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
