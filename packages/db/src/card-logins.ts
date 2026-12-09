import type { Tx } from './tenant.js';

/**
 * Bank logins with more than one card (archived ones included): a bill payment debit does not
 * say which of them it paid, so a card payment on such a login never pairs or counts as a pair
 * (docs/architecture.md).
 */
export async function loadAmbiguousCardLogins(tx: Tx, workspaceId: string): Promise<Set<string>> {
  const cards = await tx.account.findMany({
    where: { workspaceId, type: 'CREDIT_CARD', connectionId: { not: null } },
    select: { connectionId: true },
  });
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { connectionId } of cards) {
    if (!connectionId) continue;
    if (seen.has(connectionId)) ambiguous.add(connectionId);
    seen.add(connectionId);
  }
  return ambiguous;
}
