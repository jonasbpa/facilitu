import type { Tx } from './tenant.js';

/**
 * Bank logins of the workspace with more than one card (archived and private ones included): a
 * bill payment debit does not say which of them it paid, so a card payment on such a login never
 * pairs or counts as a pair (docs/architecture.md). Every member gets the same answer: the
 * database function counts all of the workspace's cards and returns only login ids.
 */
export async function loadAmbiguousCardLogins(tx: Tx): Promise<Set<string>> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT public.app_ambiguous_card_logins() AS id`;
  return new Set(rows.map((row) => row.id));
}
