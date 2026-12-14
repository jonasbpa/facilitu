import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDbClient } from './client.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { withTenant } from './tenant.js';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from './testing.js';

const base = process.env.TEST_DATABASE_URL;
// Its own database: other files in this package truncate theirs in parallel.
const url = base ? testDatabaseUrl(base, 'db_description_migration') : undefined;

const migration = readFileSync(
  new URL(
    '../prisma/migrations/20261214120000_transaction_description_unknown_raw/migration.sql',
    import.meta.url,
  ),
  'utf8',
);

/**
 * The backfill marks the text of rows stored before the cleaned text was kept apart as not
 * known to be raw, and leaves every row whose text a later read settled. It runs again here over
 * rows dated around the earlier migration (it is idempotent: the column is already nullable).
 */
describe.skipIf(!url)('the unknown raw description backfill (PostgreSQL)', () => {
  let db: PrismaClient;
  let accountId: string;
  let workspaceId: string;

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
  });
  afterAll(async () => {
    await db.$disconnect();
  });
  beforeEach(async () => {
    await truncateAll(db);
    const owner = await db.user.create({
      data: { email: 'a@example.com', name: 'A', passwordHash: 'x' },
    });
    workspaceId = (await db.workspace.create({ data: { name: 'Casa' } })).id;
    accountId = (
      await withTenant(db, { workspaceId, userId: null }, (tx) =>
        tx.account.create({
          data: {
            workspaceId,
            ownerId: owner.id,
            source: 'PROVIDER',
            type: 'CREDIT_CARD',
            name: 'C',
          },
        }),
      )
    ).id;
  });

  it('marks only bank rows from before the earlier migration that no read settled since', async () => {
    const [earlier] = await db.$queryRaw<{ finished_at: Date }[]>`
      SELECT finished_at FROM "_prisma_migrations"
      WHERE migration_name = '20261210120100_transaction_description_clean'`;
    const before = new Date((earlier?.finished_at ?? new Date()).getTime() - 86_400_000);
    const after = new Date((earlier?.finished_at ?? new Date()).getTime() + 60_000);
    const row = (
      externalId: string,
      fields: {
        createdAt: Date;
        source?: 'PROVIDER' | 'MANUAL';
        descriptionClean?: string;
        descriptionIsFallback?: boolean;
      },
    ) =>
      withTenant(db, { workspaceId, userId: null }, (tx) =>
        tx.transaction.create({
          data: {
            workspaceId,
            accountId,
            externalId,
            source: fields.source ?? 'PROVIDER',
            date: new Date('2026-11-03T00:00:00Z'),
            amountCents: -1_000n,
            descriptionRaw: 'Compra a Vista sem Juros',
            description: 'Compra a Vista sem Juros',
            descriptionClean: fields.descriptionClean ?? null,
            descriptionIsFallback: fields.descriptionIsFallback ?? false,
            createdAt: fields.createdAt,
          },
        }),
      );
    await row('legacy', { createdAt: before });
    // Read again after the earlier migration while the bank still gave only the generic cleaned
    // text: stored as both texts, still not settled.
    await row('regeneric', { createdAt: before, descriptionClean: 'Compra a Vista sem Juros' });
    // Read again after the earlier migration, with a raw and a cleaned text: settled.
    await row('settled', { createdAt: before, descriptionClean: 'Mercado' });
    await row('fallback', { createdAt: before, descriptionIsFallback: true });
    await row('typed', { createdAt: before, source: 'MANUAL' });
    await row('recent', { createdAt: after });
    // Privileged, as migrations run. It is idempotent: the column is already nullable.
    await db.$transaction(async (tx) => {
      for (const statement of migration.split(/;\s*\n(?=ALTER|DO)/)) {
        await tx.$executeRawUnsafe(statement.trim().replace(/;$/, ''));
      }
    });

    const rows = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      tx.transaction.findMany({ where: { workspaceId }, orderBy: { externalId: 'asc' } }),
    );
    expect(
      Object.fromEntries(rows.map((each) => [each.externalId, each.descriptionIsFallback])),
    ).toEqual({
      fallback: true,
      legacy: null,
      recent: false,
      regeneric: null,
      settled: false,
      typed: false,
    });
  });
});
