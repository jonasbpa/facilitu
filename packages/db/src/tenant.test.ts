import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDbClient } from './client.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { withTenant } from './tenant.js';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from './testing.js';

const base = process.env.TEST_DATABASE_URL;
const url = base ? testDatabaseUrl(base, 'db') : undefined;

describe.skipIf(!url)('row-level security (ADR 0004)', () => {
  let db: PrismaClient;
  let ana: string;
  let bia: string;
  let houseA: string;
  let houseB: string;
  let sharedAccount: string;
  let privateAccount: string;

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncateAll(db);
    const user = (email: string) =>
      db.user.create({ data: { email, name: email, passwordHash: 'x' } }).then((u) => u.id);
    ana = await user('ana@example.com');
    bia = await user('bia@example.com');
    houseA = (await db.workspace.create({ data: { name: 'A' } })).id;
    houseB = (await db.workspace.create({ data: { name: 'B' } })).id;

    const account = (workspaceId: string, ownerId: string, visibility: 'SHARED' | 'PRIVATE') =>
      db.account
        .create({
          data: {
            workspaceId,
            ownerId,
            visibility,
            source: 'MANUAL',
            type: 'CHECKING',
            name: `${visibility} account`,
          },
        })
        .then((a) => a.id);
    sharedAccount = await account(houseA, ana, 'SHARED');
    privateAccount = await account(houseA, ana, 'PRIVATE');
    await account(houseB, bia, 'SHARED');

    const transaction = (workspaceId: string, accountId: string, amountCents: bigint) =>
      db.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'MANUAL',
          date: new Date('2026-11-01'),
          amountCents,
          descriptionRaw: 'x',
          description: 'x',
        },
      });
    await transaction(houseA, sharedAccount, -1000n);
    await transaction(houseA, privateAccount, -5000n);
  });

  it('shows only the scoped workspace, whatever the query asks for', async () => {
    const accounts = await withTenant(db, { workspaceId: houseB, userId: bia }, (tx) =>
      tx.account.findMany(),
    );
    expect(accounts.map((a) => a.name)).toEqual(['SHARED account']);
    const leaked = await withTenant(db, { workspaceId: houseB, userId: bia }, (tx) =>
      tx.transaction.findMany({ where: { workspaceId: houseA } }),
    );
    expect(leaked).toEqual([]);
  });

  it('hides private accounts and their transactions from other members, including totals', async () => {
    await db.membership.createMany({
      data: [
        { workspaceId: houseA, userId: ana, role: 'OWNER' },
        { workspaceId: houseA, userId: bia, role: 'MEMBER' },
      ],
    });
    const totalFor = (userId: string | null) =>
      withTenant(db, { workspaceId: houseA, userId }, (tx) =>
        tx.transaction.aggregate({ _sum: { amountCents: true } }),
      ).then((result) => result._sum.amountCents);

    expect(await totalFor(ana)).toBe(-6000n);
    expect(await totalFor(bia)).toBe(-1000n);
    // System jobs (no user) see everything in the workspace.
    expect(await totalFor(null)).toBe(-6000n);
  });

  it('refuses writes into another workspace or into an invisible account', async () => {
    await expect(
      withTenant(db, { workspaceId: houseB, userId: bia }, (tx) =>
        tx.account.create({
          data: {
            workspaceId: houseA,
            ownerId: bia,
            source: 'MANUAL',
            type: 'CASH',
            name: 'intruder',
          },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withTenant(db, { workspaceId: houseA, userId: bia }, (tx) =>
        tx.transaction.create({
          data: {
            workspaceId: houseA,
            accountId: privateAccount,
            source: 'MANUAL',
            date: new Date('2026-11-02'),
            amountCents: -1n,
            descriptionRaw: 'x',
            description: 'x',
          },
        }),
      ),
    ).rejects.toThrow();

    const updated = await withTenant(db, { workspaceId: houseA, userId: bia }, (tx) =>
      tx.account.updateMany({ where: { id: privateAccount }, data: { name: 'renamed' } }),
    );
    expect(updated.count).toBe(0);
  });

  it('sees nothing when the scope is missing', async () => {
    const rows = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE facilitoo_app');
      return tx.account.findMany();
    });
    expect(rows).toEqual([]);
  });
});
