import { createDbClient, type PrismaClient } from '@facilitu/db';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from '@facilitu/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SnapshotService } from './snapshot.service.js';

const base = process.env.TEST_DATABASE_URL;
const url = base ? testDatabaseUrl(base, 'worker') : undefined;

describe.skipIf(!url)('SnapshotService (PostgreSQL)', () => {
  let db: PrismaClient;

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
  });
  afterAll(async () => {
    await db.$disconnect();
  });
  beforeEach(async () => {
    await truncateAll(db);
  });

  it('keeps one snapshot per account and month, refreshed daily', async () => {
    const user = await db.user.create({
      data: { email: 'a@x.com', name: 'Ana', passwordHash: 'x' },
    });
    const workspace = await db.workspace.create({ data: { name: 'Casa' } });
    const account = await db.account.create({
      data: {
        workspaceId: workspace.id,
        ownerId: user.id,
        source: 'MANUAL',
        type: 'CHECKING',
        name: 'Conta',
        balanceCents: 1_000n,
      },
    });
    const snapshots = new SnapshotService(db);
    await snapshots.snapshotBalances(new Date('2026-11-06T12:00:00Z'));
    await db.account.update({ where: { id: account.id }, data: { balanceCents: 2_500n } });
    await snapshots.snapshotBalances(new Date('2026-11-07T12:00:00Z'));
    await snapshots.snapshotBalances(new Date('2026-12-01T12:00:00Z'));

    const rows = await db.balanceSnapshot.findMany({ orderBy: { month: 'asc' } });
    expect(rows.map((row) => [row.month, row.balanceCents])).toEqual([
      ['2026-11', 2_500n],
      ['2026-12', 2_500n],
    ]);
  });
});
