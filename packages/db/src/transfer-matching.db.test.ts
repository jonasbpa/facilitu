import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadCardStates, storedCardPairCounts } from './cards.js';
import { createDbClient } from './client.js';
import {
  applyTransferMatching,
  changeAccountKeepingPairs,
  ensureSystemCategories,
} from './finance.js';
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
  let account: (name: string, type: 'CHECKING' | 'CREDIT_CARD') => Promise<string>;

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
    account = (name: string, type: 'CHECKING' | 'CREDIT_CARD') =>
      db.account
        .create({
          data: {
            workspaceId,
            ownerId: owner.id,
            connectionId,
            externalId: name,
            source: 'PROVIDER',
            type,
            // Nubank: "Pagamento de fatura" is its own bill payment text, valid on an account
            // named after it.
            name: `NUBANK ${name}`,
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

  it('never pairs a leg a person hid while the run was matching', async () => {
    // The run reads its candidates; before it writes, a person hides the card credit (another
    // transaction, which commits). The run must not pair it, nor the debit alone.
    const scope = { workspaceId, userId: null };
    const run = withTenant(db, scope, (tx) => {
      let first = true;
      const transaction = new Proxy(tx.transaction, {
        get(target, key, receiver) {
          if (key !== 'findMany') return Reflect.get(target, key, receiver) as unknown;
          return async (args: Parameters<typeof target.findMany>[0]) => {
            const found = await target.findMany(args);
            if (first) {
              first = false;
              await db.transaction.update({
                where: { id: ids.credit ?? '' },
                data: { ignored: true },
              });
            }
            return found;
          };
        },
      });
      const paused = new Proxy(tx, {
        get: (target, key, receiver) =>
          key === 'transaction' ? transaction : (Reflect.get(target, key, receiver) as unknown),
      });
      return applyTransferMatching(paused, workspaceId, '2026-12-01', '2026-12-10', '2026-12-31');
    });
    await expect(run).rejects.toThrow('TRANSFER_PAIR_CONFLICT');
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('never pairs a debit whose category a person cleared while the run was matching', async () => {
    // The debit's only payment evidence is a person's card_payment category. The run reads its
    // candidates; before it writes, the person clears that category (another transaction, which
    // commits). The run must neither pair it nor overwrite the edit.
    const card = (await db.transaction.findFirst({ where: { id: ids.credit ?? '' } }))?.accountId;
    const checking = (await db.transaction.findFirst({ where: { id: ids.early ?? '' } }))
      ?.accountId;
    const categories = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      ensureSystemCategories(tx, workspaceId),
    );
    const debit = await db.transaction.create({
      data: {
        workspaceId,
        accountId: checking ?? '',
        source: 'MANUAL',
        date: new Date('2026-12-20T00:00:00.000Z'),
        amountCents: -7_000n,
        descriptionRaw: 'Pix enviado',
        description: 'Pix enviado',
        categoryId: categories.get('card_payment') ?? null,
        categorySource: 'USER',
      },
    });
    const credit = await db.transaction.create({
      data: {
        workspaceId,
        accountId: card ?? '',
        source: 'MANUAL',
        date: new Date('2026-12-20T00:00:00.000Z'),
        amountCents: 7_000n,
        status: 'PENDING',
        descriptionRaw: 'Pagamento recebido',
        description: 'Pagamento recebido',
      },
    });
    const scope = { workspaceId, userId: null };
    const run = withTenant(db, scope, (tx) => {
      let first = true;
      const transaction = new Proxy(tx.transaction, {
        get(target, key, receiver) {
          if (key !== 'findMany') return Reflect.get(target, key, receiver) as unknown;
          return async (args: Parameters<typeof target.findMany>[0]) => {
            const found = await target.findMany(args);
            if (first) {
              first = false;
              // What TransactionsService.update writes when a person clears the category.
              await db.transaction.update({
                where: { id: debit.id },
                data: { categoryId: null, categorySource: null },
              });
            }
            return found;
          };
        },
      });
      const paused = new Proxy(tx, {
        get: (target, key, receiver) =>
          key === 'transaction' ? transaction : (Reflect.get(target, key, receiver) as unknown),
      });
      return applyTransferMatching(paused, workspaceId, '2026-12-18', '2026-12-22', '2026-12-31');
    });
    await expect(run).rejects.toThrow('TRANSFER_PAIR_CONFLICT');
    const after = await db.transaction.findMany({
      where: { id: { in: [debit.id, credit.id] } },
      select: { transferPairId: true, categoryId: true, categorySource: true },
    });
    expect(after.every((each) => each.transferPairId === null)).toBe(true);
    expect(after.every((each) => each.categoryId === null && each.categorySource === null)).toBe(
      true,
    );
  });

  it('never pairs a card credit whose identity disagrees outside the matching window', async () => {
    // A R$60 copy of the card credit's institution id, dated before the window's padding.
    const credit = await db.transaction.update({
      where: { id: ids.credit ?? '' },
      data: { providerId: 'inst-x' },
    });
    await db.transaction.create({
      data: {
        workspaceId,
        accountId: credit.accountId,
        source: 'MANUAL',
        date: new Date('2026-11-23T00:00:00.000Z'),
        amountCents: 6_000n,
        status: 'PENDING',
        descriptionRaw: 'Pagamento recebido',
        description: 'Pagamento recebido',
        providerId: 'inst-x',
      },
    });
    const created = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    expect(created).toBe(0);
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('never keeps or makes a pair on a card credit whose copy a person made a refund', async () => {
    // A POSTED copy of the card credit's institution id, outside the matching window's padding
    // but within a payment's lag of the debit, with neutral text: only its category says refund.
    const scope = { workspaceId, userId: null };
    const credit = await db.transaction.update({
      where: { id: ids.credit ?? '' },
      data: { providerId: 'inst-x', status: 'PENDING' },
    });
    await db.transaction.delete({ where: { id: ids.late ?? '' } });
    const categories = await withTenant(db, scope, (tx) => ensureSystemCategories(tx, workspaceId));
    const copy = await db.transaction.create({
      data: {
        workspaceId,
        accountId: credit.accountId,
        source: 'MANUAL',
        date: new Date('2026-12-06T00:00:00.000Z'),
        amountCents: 10_000n,
        descriptionRaw: 'AJUSTE',
        description: 'AJUSTE',
        providerId: 'inst-x',
        categoryId: categories.get('shopping') ?? null,
        categorySource: 'PROVIDER',
      },
    });
    // The window ends on Nov 30, so its padding reaches the pair (Dec 4 and 5), not the copy.
    const match = () =>
      withTenant(db, scope, (tx) =>
        applyTransferMatching(tx, workspaceId, '2026-11-29', '2026-11-30', '2026-12-10'),
      );
    const choose = (key: string, categorySource: 'USER' | 'PROVIDER') =>
      db.transaction.update({
        where: { id: copy.id },
        data: { categoryId: categories.get(key) ?? null, categorySource },
      });
    for (const key of ['shopping', 'refunds']) {
      await choose(key, 'USER');
      expect(await match(), key).toBe(0);
    }
    // An automatic category says nothing: the credit pairs.
    await choose('shopping', 'PROVIDER');
    expect(await match()).toBe(1);
    const { transferPairId } = await db.transaction.findUniqueOrThrow({ where: { id: credit.id } });
    const counts = () =>
      withTenant(db, scope, (tx) =>
        storedCardPairCounts(tx, workspaceId, transferPairId ?? '', '2026-12-10'),
      );
    expect(await counts()).toBe(true);
    await choose('shopping', 'USER');
    expect(await counts()).toBe(false);
  });

  it('never pairs a debit whose account a person renamed while the run was matching', async () => {
    // The bank's bill payment text counts only on an account named after the bank. The run reads
    // its candidates; before it writes, a person renames the checking accounts (another
    // transaction, which commits). The run must not pair them.
    const scope = { workspaceId, userId: null };
    const run = withTenant(db, scope, (tx) => {
      let first = true;
      const transaction = new Proxy(tx.transaction, {
        get(target, key, receiver) {
          if (key !== 'findMany') return Reflect.get(target, key, receiver) as unknown;
          return async (args: Parameters<typeof target.findMany>[0]) => {
            const found = await target.findMany(args);
            if (first) {
              first = false;
              await db.account.updateMany({
                where: { workspaceId, type: 'CHECKING' },
                data: { name: 'Despesas' },
              });
            }
            return found;
          };
        },
      });
      const paused = new Proxy(tx, {
        get: (target, key, receiver) =>
          key === 'transaction' ? transaction : (Reflect.get(target, key, receiver) as unknown),
      });
      return applyTransferMatching(paused, workspaceId, '2026-12-01', '2026-12-10', '2026-12-31');
    });
    await expect(run).rejects.toThrow('TRANSFER_PAIR_CONFLICT');
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('releases a card payment pair when its debit account is renamed away from the bank', async () => {
    const scope = { workspaceId, userId: null };
    await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    const paired = (await rows()).filter((each) => each.transferPairId !== null);
    expect(paired).toHaveLength(2);
    const debit = await db.transaction.findFirstOrThrow({
      where: { id: { in: paired.map((each) => each.id) }, amountCents: { lt: 0n } },
    });
    const rename = (name: string) =>
      withTenant(db, scope, (tx) =>
        changeAccountKeepingPairs(tx, workspaceId, debit.accountId, '2026-12-10', () =>
          tx.account.update({ where: { id: debit.accountId }, data: { name } }),
        ),
      );
    // Still named after the bank: the pair still counts and stays.
    await rename('NUBANK CONTA');
    expect((await rows()).filter((each) => each.transferPairId !== null)).toHaveLength(2);
    // Renamed away from it: the bill would no longer count the pair, so no row keeps it.
    await rename('Despesas');
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('releases a pair with a private card when another member renames the debit account', async () => {
    // The card is its owner's private account: the member who renames the shared checking
    // account cannot see it, yet the pair it leaves must not survive the rename.
    const scope = { workspaceId, userId: null };
    await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    const paired = (await rows()).filter((each) => each.transferPairId !== null);
    expect(paired).toHaveLength(2);
    const [debit, credit] = await Promise.all([
      db.transaction.findFirstOrThrow({
        where: { id: { in: paired.map((each) => each.id) }, amountCents: { lt: 0n } },
      }),
      db.transaction.findFirstOrThrow({
        where: { id: { in: paired.map((each) => each.id) }, amountCents: { gt: 0n } },
      }),
    ]);
    await db.account.update({ where: { id: credit.accountId }, data: { visibility: 'PRIVATE' } });
    const member = await db.user.create({
      data: { email: 'b@example.com', name: 'B', passwordHash: 'x' },
    });
    const renamed = await withTenant(db, { workspaceId, userId: member.id }, (tx) =>
      changeAccountKeepingPairs(tx, workspaceId, debit.accountId, '2026-12-10', () =>
        tx.account.update({ where: { id: debit.accountId }, data: { name: 'Despesas' } }),
      ),
    );
    expect(renamed.name).toBe('Despesas');
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('never pairs a card payment on a login with more than one card', async () => {
    // A second card of the same login, even archived: the debit does not say which it paid.
    const other = await account('Card 2', 'CREDIT_CARD');
    await db.account.update({ where: { id: other }, data: { archivedAt: new Date() } });
    const created = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    expect(created).toBe(0);
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('never pairs a second row of a debit already paired', async () => {
    const scope = { workspaceId, userId: null };
    await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    // Only the paired debit remains as a candidate for the new credit.
    await db.transaction.delete({ where: { id: ids.late ?? '' } });
    // The paired debit (Dec 4) comes back as another row with the same institution id.
    const [early] = await db.transaction.findMany({ where: { id: ids.early ?? '' } });
    await db.transaction.update({
      where: { id: ids.early ?? '' },
      data: { providerId: 'debit-1' },
    });
    const card = (await db.transaction.findFirst({ where: { id: ids.credit ?? '' } }))?.accountId;
    await db.transaction.create({
      data: {
        workspaceId,
        accountId: early?.accountId ?? '',
        source: 'MANUAL',
        date: new Date('2026-12-04T00:00:00.000Z'),
        amountCents: -10_000n,
        descriptionRaw: 'Pagamento de fatura',
        description: 'Pagamento de fatura',
        providerId: 'debit-1',
      },
    });
    await db.transaction.create({
      data: {
        workspaceId,
        accountId: card ?? '',
        source: 'MANUAL',
        date: new Date('2026-12-04T00:00:00.000Z'),
        amountCents: 10_000n,
        status: 'PENDING',
        descriptionRaw: 'Pagamento recebido',
        description: 'Pagamento recebido',
      },
    });
    const created = await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    expect(created).toBe(0);
  });

  it('decides a login with a private second card the same way for every member', async () => {
    const scope = { workspaceId, userId: null };
    await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-10'),
    );
    const card = (await db.transaction.findFirst({ where: { id: ids.credit ?? '' } }))?.accountId;
    await db.account.update({ where: { id: card ?? '' }, data: { closingDay: 1, dueDay: 7 } });
    await db.transaction.create({
      data: {
        workspaceId,
        accountId: card ?? '',
        source: 'MANUAL',
        date: new Date('2026-11-20T00:00:00.000Z'),
        amountCents: -10_000n,
        descriptionRaw: 'COMPRA',
        description: 'Compra',
      },
    });
    // The owner's second card on the same login, private: other members never see it.
    const other = await account('Card 2', 'CREDIT_CARD');
    await db.account.update({ where: { id: other }, data: { visibility: 'PRIVATE' } });
    const viewer = await db.user.create({
      data: { email: 'b@example.com', name: 'B', passwordHash: 'x' },
    });
    const owner = (await db.account.findFirst({ where: { id: other } }))?.ownerId ?? '';
    const december = async (userId: string | null) => {
      const { states } = await withTenant(db, { workspaceId, userId }, (tx) =>
        loadCardStates(tx, workspaceId, '2026-12-10', [card ?? '']),
      );
      return states[0]?.bills.find((bill) => bill.month === '2026-12');
    };
    const members: [string, string | null][] = [
      ['system', null],
      ['owner', owner],
      ['viewer', viewer.id],
    ];
    for (const [who, userId] of members) {
      expect(await december(userId), who).toMatchObject({
        status: 'UNCONFIRMED',
        paidCents: 0,
      });
    }
  });

  it('never pairs a boleto that names another issuer with this login card', async () => {
    // An Inter checking boleto paid a Nubank bill; the Inter card has an unrelated PENDING
    // payment credit of the same amount.
    const legs = await db.transaction.findMany({
      where: { id: { in: [ids.early ?? '', ids.credit ?? ''] } },
    });
    const checking = legs.find((leg) => leg.id === ids.early)?.accountId ?? '';
    const card = legs.find((leg) => leg.id === ids.credit)?.accountId ?? '';
    await db.transaction.deleteMany({});
    const add = (accountId: string, amountCents: bigint, data: Record<string, unknown>) =>
      db.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'PROVIDER',
          date: new Date('2026-12-03T00:00:00.000Z'),
          amountCents,
          descriptionRaw: String(data.descriptionRaw),
          description: String(data.descriptionRaw),
          ...data,
        },
      });
    await add(checking, -10_000n, {
      descriptionRaw: 'Pagamento de boleto da fatura Nubank',
      operationType: 'BOLETO',
      providerCategory: 'Credit card payment',
    });
    await add(card, 10_000n, {
      descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
      providerCategory: 'Transfer - Internal',
      status: 'PENDING',
    });
    const created = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-31'),
    );
    expect(created).toBe(0);
    expect((await rows()).every((each) => each.transferPairId === null)).toBe(true);
  });

  it('never pairs another bank bill payment text on this login', async () => {
    // An Inter login with one Inter card: a "Pgto Fat Cartao C6" debit names C6's card, not
    // the Inter card that has an unrelated PENDING payment credit of the same amount.
    const legs = await db.transaction.findMany({
      where: { id: { in: [ids.early ?? '', ids.credit ?? ''] } },
    });
    const checking = legs.find((leg) => leg.id === ids.early)?.accountId ?? '';
    const card = legs.find((leg) => leg.id === ids.credit)?.accountId ?? '';
    await db.transaction.deleteMany({});
    await db.account.updateMany({
      where: { workspaceId },
      data: { name: 'BANCO INTER' },
    });
    const add = (accountId: string, amountCents: bigint, data: Record<string, unknown>) =>
      db.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'PROVIDER',
          date: new Date('2026-12-03T00:00:00.000Z'),
          amountCents,
          descriptionRaw: String(data.descriptionRaw),
          description: String(data.descriptionRaw),
          ...data,
        },
      });
    await add(checking, -10_000n, {
      descriptionRaw: 'Pgto Fat Cartao C6',
      providerCategory: 'Credit card payment',
    });
    await add(card, 10_000n, {
      descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
      providerCategory: 'Transfer - Internal',
      status: 'PENDING',
    });
    const created = await withTenant(db, { workspaceId, userId: null }, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-31'),
    );
    expect(created).toBe(0);
  });

  it('never pairs a row of a debit paired long before, whatever the window', async () => {
    const scope = { workspaceId, userId: null };
    await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-01', '2026-12-10', '2026-12-31'),
    );
    await db.transaction.delete({ where: { id: ids.late ?? '' } });
    await db.transaction.update({
      where: { id: ids.early ?? '' },
      data: { providerId: 'debit-1' },
    });
    const early = await db.transaction.findFirst({ where: { id: ids.early ?? '' } });
    const card = (await db.transaction.findFirst({ where: { id: ids.credit ?? '' } }))?.accountId;
    const add = (
      accountId: string,
      amountCents: bigint,
      descriptionRaw: string,
      providerId?: string,
    ) =>
      db.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'MANUAL',
          date: new Date('2026-12-21T00:00:00.000Z'),
          amountCents,
          descriptionRaw,
          description: descriptionRaw,
          ...(providerId ? { providerId } : { status: 'PENDING' as const }),
        },
      });
    // The Dec 4 debit comes back on Dec 21 under its institution id; a run over Dec 20–24 never
    // reads the Dec 4 row.
    await add(early?.accountId ?? '', -10_000n, 'Pagamento de fatura', 'debit-1');
    await add(card ?? '', 10_000n, 'Pagamento recebido');
    const created = await withTenant(db, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, '2026-12-20', '2026-12-24', '2026-12-31'),
    );
    expect(created).toBe(0);
  });
});
