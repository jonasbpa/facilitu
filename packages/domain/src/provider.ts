import { type Cents, negateCents, toCents, withDirection } from './money.js';

export interface ProviderAmountInput {
  /** Decimal amount as the provider sent it. */
  amount: number;
  /** Pluggy's `type`: DEBIT (money out) or CREDIT (money in) for bank accounts. */
  type?: string | null;
  accountType: string;
}

/**
 * Applies our sign convention (negative = money out) to a provider amount.
 *
 * - Bank accounts: `type` decides the direction when present, whatever the sign of `amount`.
 * - Credit cards: Pluggy reports purchases as positive amounts (the debt grows) and payments
 *   or refunds as negative, so the sign flips.
 *
 * The card convention comes from Pluggy's examples and is confirmed per bank in the Phase 3
 * data check (docs/PLAN.md section 3); it lives only here so a correction is one change.
 */
export function normalizeProviderAmount({ amount, type, accountType }: ProviderAmountInput): Cents {
  const cents = toCents(amount);
  if (accountType === 'CREDIT_CARD') return negateCents(cents);
  if (type === 'DEBIT') return withDirection(cents, 'out');
  if (type === 'CREDIT') return withDirection(cents, 'in');
  return cents;
}
