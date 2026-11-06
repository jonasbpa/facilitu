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
