import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { createDbClient } from './client.js';
import type { PrismaClient } from './generated/prisma/client.js';

/**
 * Helpers for tests that need a real PostgreSQL (RLS cannot be faked). They run only when
 * TEST_DATABASE_URL is set, which CI does; use a dedicated database, it is truncated freely.
 */

/**
 * The same server with another database name, so packages whose tests run in parallel (turbo)
 * never truncate each other's rows: `testDatabaseUrl(url, 'worker')` → `..._worker`.
 */
export function testDatabaseUrl(baseUrl: string, suffix: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname}_${suffix}`;
  return url.toString();
}

/** Creates the database when missing and applies every migration. */
export async function prepareTestDatabase(databaseUrl: string): Promise<void> {
  const target = new URL(databaseUrl);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected test database name: ${name}`);

  const maintenance = new URL(databaseUrl);
  maintenance.pathname = '/postgres';
  const admin = createDbClient(maintenance.toString());
  try {
    const rows = await admin.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${name}) AS found`;
    if (!rows[0]?.found) await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }

  const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: packageRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${result.stdout}\n${result.stderr}`);
  }
}

/** Empties every application table, keeping the migration history. */
export async function truncateAll(db: PrismaClient): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const list = tables.map(({ tablename }) => `"${tablename}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE ${list} CASCADE`);
}
