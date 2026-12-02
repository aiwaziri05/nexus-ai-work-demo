import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.sandbox.spec.ts'],
    testTimeout: 45_000,
    hookTimeout: 30_000,
  },
});
