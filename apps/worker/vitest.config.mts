import { existsSync } from 'node:fs';

import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// TEST_DATABASE_URL turns on the sync tests against a real PostgreSQL (gitignored .env.test
// locally, the workflow in CI).
if (existsSync('.env.test')) process.loadEnvFile('.env.test');

export default defineConfig({
  // NestJS dependency injection needs emitDecoratorMetadata, which Vite's default transform
  // (Oxc) does not emit; SWC does.
  oxc: false,
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    // Creating and migrating the test database can take a while on a busy CI runner.
    hookTimeout: 60_000,
  },
});
