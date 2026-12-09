import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDbClient } from './client.js';
import { applyTransferMatching } from './finance.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { withTenant } from './tenant.js';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from './testing.js';

const base = process.env.TEST_DATABASE_URL;
// Its own database: other files in this package truncate theirs in parallel.
const url = base ? testDatabaseUrl(base, 'db_matching') : undefined;

/**
 * Transfer matching runs from several jobs at once (one per bank connection, and imports): two
 * runs whose windows overlap must never leave a pair with one leg.
 */
describe.skipIf(!url)('transfer matching (PostgreSQL)', () => {
  let db: PrismaClient;
  let workspaceId: string;
  let ids: Record<string, string>;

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
    // One bank login: a card bill payment pairs only within it.
    const connectionId = (
      await db.connection.create({ data: { workspaceId, ownerId: owner.id, externalId: 'item' } })
    ).id;
    const account = (name: string, type: 'CHECKING' | 'CREDIT_CARD') =>
      db.account
        .create({
          data: {
            workspaceId,
            ownerId: owner.id,
            connectionId,
            externalId: name,
            source: 'PROVIDER',
            type,
            name,
          },
        })
        .then((created) => created.id);
    const checkingA = await account('A', 'CHECKING');
    const checkingB = await account('B', 'CHECKING');
    const card = await account('Card', 'CREDIT_CARD');
    const row = (accountId: string, date: string, amountCents: bigint, descriptionRaw: string) =>
      db.transaction
        .create({
          data: {
            workspaceId,
            accountId,
            source: 'MANUAL',
            date: new Date(`${date}T00:00:00.000Z`),
            amountCents,
            descriptionRaw,
            description: descriptionRaw,
          },
        })
        .then((created) => created.id);
    ids = {
      early: await row(checkingA, '2026-12-04', -10_000n, 'Pagamento de fatura'),
      credit: await row(card, '2026-12-05', 10_000n, 'Pagamento recebido'),
      late: await row(checkingB, '2026-12-06', -10_000n, 'Pagamento de fatura'),
    };
  });

  const rows = () =>
    db.transaction.findMany({ select: { id: true, transferPairId: true }, orderBy: { id: 'asc' } });

  it('never leaves a one-legged pair when two runs overlap', async () => {
    let releaseFirst = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstMatched = () => {};
    const matched = new Promise<void>((resolve) => {
      firstMatched = resolve;
    });
    const scope = { workspaceId, userId: null };
    // The first run sees Dec 4 and Dec 5, and holds its transaction open after matching.
    const first = withTenant(db, scope, async (tx) => {
      await applyTransferMatching(tx, workspaceId, '2026-11-29', '2026-11-30');
      firstMatched();
      await gate;
    });
    await matched;
    // The second run sees Dec 5 and Dec 6 while the first has not committed yet.
    const second = withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-10', '2026-12-10'),
    );
    setTimeout(releaseFirst, 300);
    await first;
    await second;

    const pairs = new Map<string, number>();
    for (const { transferPairId } of await rows()) {
      if (transferPairId) pairs.set(transferPairId, (pairs.get(transferPairId) ?? 0) + 1);
    }
    expect([...pairs.values()]).toEqual([2]);
    const byId = new Map((await rows()).map((each) => [each.id, each.transferPairId]));
    expect(byId.get(ids.credit ?? '')).toBe(byId.get(ids.early ?? ''));
    expect(byId.get(ids.late ?? '')).toBeNull();
  });
});
