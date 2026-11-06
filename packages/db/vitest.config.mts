import { existsSync } from 'node:fs';

import { defineConfig } from 'vitest/config';

// TEST_DATABASE_URL turns on the row-level security tests (gitignored .env.test locally, the
// workflow in CI).
if (existsSync('.env.test')) process.loadEnvFile('.env.test');

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Database tests share one PostgreSQL; run files one after another.
    fileParallelism: false,
    // Creating and migrating the test database can take a while on a busy CI runner.
    hookTimeout: 60_000,
  },
});
