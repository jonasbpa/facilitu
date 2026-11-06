import { existsSync } from 'node:fs';

import { defineConfig } from 'prisma/config';

// Prisma 7 no longer reads .env on its own. Real environments set variables directly.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // `prisma generate` runs without a database (CI, image builds), so the URL may be empty
    // there; migrate and studio fail fast with Prisma's own error when it is missing.
    url: process.env.DATABASE_URL ?? '',
  },
});
