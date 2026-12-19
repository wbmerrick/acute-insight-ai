import { defineConfig } from 'vitest/config';

// infra has its own config so vitest never climbs to the app's (whose plugins aren't installed here).
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
