/** Formats what was typed as DD/MM/AAAA while the person types, keeping only digits. */
export function maskDateInput(text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Reads DD/MM/AAAA into YYYY-MM-DD. Returns null when it is not a real calendar date. */
export function parseDateInput(text: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const iso = `${String(year)}-${String(month)}-${String(day)}`;
  return date.toISOString().slice(0, 10) === iso ? iso : null;
}

/** YYYY-MM-DD as the editable DD/MM/AAAA. */
export function dateToInput(date: string): string {
  const [year = '', month = '', day = ''] = date.split('-');
  return `${day}/${month}/${year}`;
}

/** Formats what was typed as MM/AAAA. */
export function maskMonthInput(text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 6);
  return digits.length <= 2 ? digits : `${digits.slice(0, 2)}/${digits.slice(2)}`;
}

/** Reads MM/AAAA into YYYY-MM. Returns null when it is not a real month. */
export function parseMonthInput(text: string): string | null {
  const match = /^(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [, month, year] = match;
  return Number(month) >= 1 && Number(month) <= 12 ? `${String(year)}-${String(month)}` : null;
}

/** YYYY-MM as the editable MM/AAAA. */
export function monthToInput(month: string): string {
  const [year = '', monthNumber = ''] = month.split('-');
  return `${monthNumber}/${year}`;
}
