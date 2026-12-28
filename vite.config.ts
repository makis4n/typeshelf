import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [solid()],
  test: {
    // The engine is plain TypeScript with no DOM, so unit tests run in Node.
    environment: 'node',
    // GitHub's shared machines can take several times as long (see `src/import/testing/limits.ts`).
    testTimeout: process.env.CI ? 20_000 : 5_000,
    include: ['src/**/*.test.ts', 'worker/**/*.test.ts'],
  },
});
