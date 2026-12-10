import { defineConfig } from 'vitest/config';

/**
 * Server-side unit tests (node environment). Client tests keep using
 * vitest.config.ts. Run with: npm run test:server
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['server/src/**/*.test.ts'],
  },
});
