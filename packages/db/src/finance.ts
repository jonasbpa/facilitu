import { randomUUID } from 'node:crypto';

import {
  addDays,
  type CategorizationContext,
  categorize,
  cleanDescription,
  type DateOnly,
  fromDateOnly,
  matchTransfers,
  merchantKeyOf,
  systemCategories,
  todayIn,
  toDateOnly,
} from '@facilitu/domain';

import { loadAmbiguousCardLogins } from './card-logins.js';
import { categorySignals, storedCardPairCounts } from './cards.js';
import type { CategorySource } from './generated/prisma/enums.js';
import { asSystem, type Tx } from './tenant.js';

/**
 * Finance helpers shared by the api (imports, manual entries) and the worker (provider sync).
 * Every function takes a tenant transaction (`withTenant`), so RLS applies.
 */

/** Creates the system category tree for a workspace when missing; returns key → id. */
export async function ensureSystemCategories(
  tx: Tx,
  workspaceId: string,
): Promise<Map<string, string>> {
  const load = async () => {
    const rows = await tx.category.findMany({
      where: { workspaceId, key: { not: null } },
      select: { id: true, key: true },
    });
    return new Map(rows.map((row) => [row.key ?? '', row.id]));
  };
  let byKey = await load();
  if (byKey.size >= systemCategories.length) return byKey;

  for (const level of [false, true]) {
    const missing = systemCategories.filter(
      (category) => Boolean(category.parent) === level && !byKey.has(category.key),
    );
    if (missing.length === 0) continue;
    await tx.category.createMany({
      data: missing.map((category) => ({
        workspaceId,
        key: category.key,
        kind: category.kind,
        parentId: category.parent ? (byKey.get(category.parent) ?? null) : null,
      })),
      skipDuplicates: true,
    });
    byKey = await load();
  }
  return byKey;
}

/** Rules, merchant memory and the category ids the categorizer needs, loaded once per batch. */
export async function loadCategorizationContext(
  tx: Tx,
  workspaceId: string,
): Promise<CategorizationContext> {
  const categoryIdByKey = await ensureSystemCategories(tx, workspaceId);
  const [rules, memories, categories] = await Promise.all([
    tx.categoryRule.findMany({ where: { workspaceId } }),
    tx.merchantMemory.findMany({ where: { workspaceId } }),
    tx.category.findMany({ where: { workspaceId }, select: { id: true, kind: true } }),
  ]);
  return {
    rules,
    memory: new Map(memories.map((memory) => [memory.merchantKey, memory.categoryId])),
    categoryIdByKey,
    kindById: new Map(categories.map((category) => [category.id, category.kind])),
  };
}

export interface NewTransactionInput {
  accountId: string;
  descriptionRaw: string;
  /** Signed; the category picked must fit it (`categoryFitsAmount`). */
  amountCents: number;
  merchantName?: string | null;
  providerCategory?: string | null;
}

export interface Enrichment {
  description: string;
  merchantKey: string | null;
  categoryId: string | null;
  categorySource: CategorySource | null;
}

/** Description cleanup, merchant key and category for a transaction seen for the first time. */
export function enrichTransaction(
  input: NewTransactionInput,
  context: CategorizationContext,
): Enrichment {
  const description = cleanDescription(input.descriptionRaw);
  const merchantKey = merchantKeyOf(description, input.merchantName);
  const result = categorize(
    {
      description,
      descriptionRaw: input.descriptionRaw,
      merchantKey,
      accountId: input.accountId,
      providerCategory: input.providerCategory ?? null,
      amountCents: input.amountCents,
    },
    context,
  );
  return {
    description,
    merchantKey,
    categoryId: result?.categoryId ?? null,
    categorySource: result?.source ?? null,
  };
}

/**
 * Serializes everything that creates or moves transfer pairs in a workspace (transfer matching
 * from each connection's sync and from imports, stale-row hand-overs, unlinking). Taken at the
 * start of the caller's transaction and held until it ends, so a run reads the pairs the
 * previous one committed instead of pairing the same credit twice.
 */
export async function lockTransferPairs(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`facilitu:transfer-pairs:${workspaceId}`}, 0))`;
}

/**
 * Applies a change to an account that card payment pairs depend on (its name says which bank's
 * bill payment text counts on it) under the workspace's transfer-pair lock, so matching never
 * pairs on the old name while it changes, and releases every card payment pair on the account
 * that counted before the change and no longer does. Pairs that did not count are left alone.
 */
export async function changeAccountKeepingPairs<T>(
  tx: Tx,
  workspaceId: string,
  accountId: string,
  today: DateOnly,
  change: () => Promise<T>,
): Promise<T> {
  await lockTransferPairs(tx, workspaceId);
  // The pairs are checked and released as the system: a pair's other leg may be another
  // member's private card, invisible to the member renaming the shared account.
  const counted = await asSystem(tx, async () => {
    const onAccount = await tx.transaction.findMany({
      where: { workspaceId, accountId, transferPairId: { not: null } },
      select: { transferPairId: true },
    });
    const cardPairs = await tx.transaction.findMany({
      where: {
        workspaceId,
        transferPairId: { in: onAccount.flatMap((row) => row.transferPairId ?? []) },
        account: { is: { type: 'CREDIT_CARD' } },
      },
      select: { transferPairId: true },
    });
    const pairIds = [...new Set(cardPairs.flatMap((row) => row.transferPairId ?? []))];
    const before: string[] = [];
    for (const pairId of pairIds) {
      if (await storedCardPairCounts(tx, workspaceId, pairId, today)) before.push(pairId);
    }
    return before;
  });
  const result = await change();
  await asSystem(tx, async () => {
    for (const pairId of counted) {
      if (await storedCardPairCounts(tx, workspaceId, pairId, today)) continue;
      await tx.transaction.updateMany({
        where: { workspaceId, transferPairId: pairId },
        data: { transferPairId: null },
      });
    }
  });
  return result;
}

/**
 * Pairs transfers between the workspace's own accounts around [from, to] (docs/architecture.md)
 * and gives both legs the transfer or card-payment category, unless a person chose one.
 * Returns how many pairs it created.
 */
export async function applyTransferMatching(
  tx: Tx,
  workspaceId: string,
  from: DateOnly,
  to: DateOnly,
  today: DateOnly = todayIn(),
): Promise<number> {
  await lockTransferPairs(tx, workspaceId);
  const candidates = await tx.transaction.findMany({
    where: {
      workspaceId,
      transferPairId: null,
      ignored: false,
      isSplit: false,
      parentId: null,
      date: { gte: fromDateOnly(addDays(from, -5)), lte: fromDateOnly(addDays(to, 5)) },
    },
    select: {
      id: true,
      accountId: true,
      date: true,
      amountCents: true,
      status: true,
      descriptionRaw: true,
      descriptionClean: true,
      providerCategory: true,
      operationType: true,
      categoryId: true,
      categorySource: true,
      source: true,
      merchantKey: true,
      providerId: true,
      replacedById: true,
      hiddenBySync: true,
      category: { select: { key: true, kind: true } },
      account: { select: { type: true, connectionId: true, name: true } },
    },
  });
  const ambiguousLogins = await loadAmbiguousCardLogins(tx);

  // Rows already paired with a candidate's institution id, from any date: another row with that
  // id is the same payment and never pairs again.
  const candidateIds = [
    ...new Set(candidates.flatMap((row) => (row.providerId ? [row.providerId] : []))),
  ];
  const pairedIdentities =
    candidateIds.length === 0
      ? []
      : await tx.transaction.findMany({
          where: {
            workspaceId,
            transferPairId: { not: null },
            providerId: { in: candidateIds },
          },
          select: { accountId: true, providerId: true },
        });
  // Every other row the bill reads for the card identities among the candidates, from any date:
  // a copy outside the window that disagrees still makes the bill count nothing of it.
  const cardIdentities = candidates.filter(
    (row) => row.account.type === 'CREDIT_CARD' && row.amountCents > 0n && row.providerId,
  );
  const identityObservations =
    cardIdentities.length === 0
      ? []
      : await tx.transaction.findMany({
          where: {
            workspaceId,
            ignored: false,
            isSplit: false,
            accountId: { in: [...new Set(cardIdentities.map((row) => row.accountId))] },
            providerId: {
              in: [...new Set(cardIdentities.flatMap((row) => row.providerId ?? []))],
            },
            // Money in dated after today has not moved yet: the bill leaves it out.
            OR: [{ amountCents: { lte: 0n } }, { date: { lte: fromDateOnly(today) } }],
          },
          select: {
            id: true,
            accountId: true,
            providerId: true,
            date: true,
            amountCents: true,
            status: true,
            descriptionRaw: true,
            descriptionClean: true,
            operationType: true,
            providerCategory: true,
            categorySource: true,
            source: true,
            category: { select: { key: true, kind: true } },
          },
        });
  const byId = new Map(candidates.map((row) => [row.id, row]));
  const pairs = matchTransfers(
    candidates.map((row) => ({
      id: row.id,
      accountId: row.accountId,
      accountType: row.account.type,
      connectionId: row.account.connectionId,
      accountName: row.account.name,
      date: toDateOnly(row.date),
      amountCents: Number(row.amountCents),
      descriptionRaw: row.descriptionRaw,
      descriptionClean: row.descriptionClean,
      providerCategory: row.providerCategory,
      operationType: row.operationType,
      ...categorySignals(row),
      categorySource: row.categorySource,
      merchantKey: row.merchantKey,
      providerId: row.providerId,
      status: row.status,
      // Visible and still marked as replaced: a person showed it again.
      userShown: row.replacedById !== null && !row.hiddenBySync,
    })),
    {
      today,
      ambiguousLogins,
      pairedIdentities,
      identityObservations: identityObservations.map((row) => ({
        ...row,
        ...categorySignals(row),
        date: toDateOnly(row.date),
        amountCents: Number(row.amountCents),
      })),
    },
  );
  if (pairs.length === 0) return 0;

  const categories = await ensureSystemCategories(tx, workspaceId);
  for (const [outflowId, inflowId] of pairs) {
    const legs = [byId.get(outflowId), byId.get(inflowId)];
    const card = legs.some((leg) => leg?.account.type === 'CREDIT_CARD');
    const categoryId = categories.get(card ? 'card_payment' : 'transfer') ?? null;
    const transferPairId = randomUUID();
    // Both legs or neither: a leg another writer paired, hid, split or changed meanwhile (a
    // person's edit takes no pair lock) fails the whole run. Each leg must still be the row
    // that was matched: unpaired, shown, unsplit, same account (and its name, login and type),
    // date, amount and category (a person's card_payment category may be its only evidence).
    const { count } = await tx.transaction.updateMany({
      where: {
        transferPairId: null,
        ignored: false,
        isSplit: false,
        parentId: null,
        OR: legs.flatMap((leg) =>
          leg
            ? [
                {
                  id: leg.id,
                  accountId: leg.accountId,
                  date: leg.date,
                  amountCents: leg.amountCents,
                  categoryId: leg.categoryId,
                  categorySource: leg.categorySource,
                  // A bank's bill payment text counts only on an account named after the bank.
                  account: {
                    is: {
                      name: leg.account.name,
                      connectionId: leg.account.connectionId,
                      type: leg.account.type,
                    },
                  },
                },
              ]
            : [],
        ),
      },
      data: { transferPairId },
    });
    if (count !== 2) throw new Error('TRANSFER_PAIR_CONFLICT');
    await tx.transaction.updateMany({
      // A category someone picked by hand stays; SQL `<> 'USER'` alone would skip NULLs.
      where: {
        id: { in: [outflowId, inflowId] },
        OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
      },
      data: { categoryId, categorySource: 'RULE' },
    });
  }
  return pairs.length;
}
