import { existsSync } from 'node:fs';

import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// TEST_DATABASE_URL / TEST_REDIS_URL turn on the tests that need real services; locally they
// live in a gitignored .env.test (see README), in CI they come from the workflow.
if (existsSync('.env.test')) process.loadEnvFile('.env.test');

export default defineConfig({
  // NestJS dependency injection needs emitDecoratorMetadata, which Vite's default transform
  // (Oxc) does not emit; SWC does.
  oxc: false,
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['src/testing/global-setup.ts'],
    // Database tests truncate shared tables; run files one after another.
    fileParallelism: false,
    // Creating and migrating the test database can take a while on a busy CI runner.
    hookTimeout: 60_000,
  },
});
