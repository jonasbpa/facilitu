/**
 * Reads money typed the Brazilian way, "1.234,56" or "-89,90" (a plain "89.90" too), into
 * integer cents. Returns null when the text is not an amount.
 */
export function parseMoneyInput(text: string): number | null {
  const value = text.trim().replace(/\s|R\$/g, '');
  const negative = value.startsWith('-') || value.startsWith('\u2212');
  const digits = value.replace(/^[-\u2212]/, '');
  let integer: string;
  let fraction: string;
  if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(digits) || /^\d+(,\d{1,2})?$/.test(digits)) {
    [integer = '0', fraction = ''] = digits.replace(/\./g, '').split(',');
  } else if (/^\d+\.\d{1,2}$/.test(digits)) {
    [integer = '0', fraction = ''] = digits.split('.');
  } else {
    return null;
  }
  const cents = Number(integer) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/** Cents as an editable "1234,56" (no thousands separator, comma decimal). */
export function centsToInput(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const magnitude = Math.abs(cents);
  return `${sign}${String(Math.floor(magnitude / 100))},${String(magnitude % 100).padStart(2, '0')}`;
}

/** Digits beyond this would leave safe-integer territory; extra keystrokes are dropped. */
const MAX_MONEY_DIGITS = 13;

/**
 * Cash-register entry: every digit typed pushes in from the right, so "2324" is 23,24 and "299"
 * is 2,99. Deleting a character drops the last digit. With `allowNegative`, typing "-" flips
 * the sign (an odd count of minus signs in the text means negative), which is kept apart from
 * the cents so "-0,00" can wait for its digits.
 */
export function maskMoneyInput(
  text: string,
  allowNegative = false,
): { cents: number; negative: boolean } {
  const digits = text.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_MONEY_DIGITS);
  const magnitude = digits ? Number(digits) : 0;
  const negative = allowNegative && (text.match(/[-−]/g) ?? []).length % 2 === 1;
  return { cents: negative && magnitude !== 0 ? -magnitude : magnitude, negative };
}

/** Cents as the masked field shows them: "0,00", "1.234,56", "-89,90". */
export function formatMoneyInput(cents: number, negative = cents < 0): string {
  const magnitude = Math.abs(cents);
  const integer = String(Math.floor(magnitude / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}${integer},${String(magnitude % 100).padStart(2, '0')}`;
}
