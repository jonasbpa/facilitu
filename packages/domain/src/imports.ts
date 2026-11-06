import { type DateOnly, isDateOnly } from './dates.js';
import { type Cents, negateCents } from './money.js';
import { foldText } from './text.js';

/** One movement read from a statement file, before it becomes a transaction. */
export interface ImportedRow {
  /** Stable id for deduplication: re-importing the same file adds nothing. */
  externalId: string;
  date: DateOnly;
  amountCents: Cents;
  description: string;
  /** 1-based line or record number, for error reports. */
  line: number;
}

export type ImportProblemCode = 'INVALID_DATE' | 'INVALID_AMOUNT' | 'MISSING_DESCRIPTION';

export interface ImportProblem {
  line: number;
  code: ImportProblemCode;
}

export interface ImportResult {
  format: 'OFX' | 'CSV';
  rows: ImportedRow[];
  problems: ImportProblem[];
}

export class ImportFormatError extends Error {
  constructor(readonly code: 'UNKNOWN_FORMAT' | 'NO_HEADER' | 'MISSING_COLUMNS' | 'EMPTY') {
    super(code);
    this.name = 'ImportFormatError';
  }
}

/**
 * Parses an amount written by a bank, exactly (no floating point): "1.234,56", "-89.90",
 * "R$ -1.234,56", "(10,00)", "10,00-" or "1234". When both separators appear, the last one is
 * the decimal mark; a lone "," is decimal (Brazilian files), and a lone "." is decimal when one
 * or two digits follow it.
 */
export function parseAmountText(text: string): Cents | null {
  let value = text.trim().replace(/R\$|\s|\u00a0/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }
  if (value.endsWith('-')) {
    negative = !negative;
    value = value.slice(0, -1);
  }
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  } else if (value.startsWith('+')) {
    value = value.slice(1);
  }
  if (!/^[\d.,]+$/.test(value) || !/\d/.test(value)) return null;

  const lastComma = value.lastIndexOf(',');
  const lastDot = value.lastIndexOf('.');
  let decimalMark: ',' | '.' | null = null;
  if (lastComma >= 0 && lastDot >= 0) decimalMark = lastComma > lastDot ? ',' : '.';
  else if (lastComma >= 0) decimalMark = value.indexOf(',') === lastComma ? ',' : null;
  else if (lastDot >= 0) {
    const decimals = value.length - lastDot - 1;
    decimalMark = value.indexOf('.') === lastDot && decimals > 0 && decimals <= 2 ? '.' : null;
  }

  let integer = value;
  let fraction = '';
  if (decimalMark) {
    const index = value.lastIndexOf(decimalMark);
    integer = value.slice(0, index);
    fraction = value.slice(index + 1);
  }
  // Thousands separators only between groups of three digits: "1.234.567", never "1,234,5".
  if (/[.,]/.test(integer) && !/^\d{1,3}([.,]\d{3})+$/.test(integer)) return null;
  integer = integer.replace(/[.,]/g, '');
  if (fraction.length > 2 || /[.,]/.test(fraction)) return null;
  const cents = Number(integer || '0') * 100 + Number(fraction.padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/** Reads "dd/mm/yyyy", "dd/mm/yy", "dd-mm-yyyy", "yyyy-mm-dd" and OFX "yyyymmdd[...]". */
export function parseDateText(text: string): DateOnly | null {
  const value = text.trim();
  let year: string | undefined;
  let month: string | undefined;
  let day: string | undefined;
  let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) [, year, month, day] = match;
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(value))) {
    [, day, month, year] = match;
    if (year?.length === 2) year = `20${year}`;
  } else if ((match = /^(\d{4})(\d{2})(\d{2})/.exec(value))) [, year, month, day] = match;
  if (!year || !month || !day) return null;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isDateOnly(date) ? date : null;
}

// --- OFX ----------------------------------------------------------------------------------------

/** Value of an OFX element inside `block`, for SGML (no closing tags) and XML flavours. */
function ofxField(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
  const value = match?.[1]?.trim();
  return value ? decodeEntities(value) : null;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function looksLikeOfx(text: string): boolean {
  return /OFXHEADER|<OFX>/i.test(text.slice(0, 2000));
}

/**
 * Parses the statement transactions of an OFX file (bank or credit card). The caller decodes
 * the bytes (many Brazilian banks write CHARSET:1252). OFX amounts are already signed from the
 * account's point of view, card statements included.
 */
export function parseOfx(text: string): ImportResult {
  if (!looksLikeOfx(text)) throw new ImportFormatError('UNKNOWN_FORMAT');
  const rows: ImportedRow[] = [];
  const problems: ImportProblem[] = [];
  const blocks = text.split(/<STMTTRN>/i).slice(1);
  blocks.forEach((rawBlock, index) => {
    const block = rawBlock.split(/<\/STMTTRN>/i)[0] ?? rawBlock;
    const line = index + 1;
    const date = parseDateText(ofxField(block, 'DTPOSTED') ?? '');
    const amountCents = parseAmountText(ofxField(block, 'TRNAMT') ?? '');
    const memo = ofxField(block, 'MEMO');
    const name = ofxField(block, 'NAME');
    const description = [name, memo && memo !== name ? memo : null].filter(Boolean).join(' - ');
    if (!date) return problems.push({ line, code: 'INVALID_DATE' });
    if (amountCents === null) return problems.push({ line, code: 'INVALID_AMOUNT' });
    if (!description) return problems.push({ line, code: 'MISSING_DESCRIPTION' });
    const fitId = ofxField(block, 'FITID');
    rows.push({
      externalId: fitId ? `ofx:${fitId}` : fallbackId(date, amountCents, description),
      date,
      amountCents,
      description,
      line,
    });
    return undefined;
  });
  if (blocks.length === 0) throw new ImportFormatError('EMPTY');
  return { format: 'OFX', rows: dedupeIds(rows), problems };
}

// --- CSV ----------------------------------------------------------------------------------------

/** RFC 4180 records with quoted fields; the delimiter is detected from the first line. */
export function parseCsvRecords(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] ?? '';
  const delimiter =
    ([';', ',', '\t'] as const)
      .map((candidate) => ({ candidate, count: firstLine.split(candidate).length }))
      .sort((a, b) => b.count - a.count)[0]?.candidate ?? ',';

  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records.filter((row) => row.some((cell) => cell.trim() !== ''));
}

const columnNames = {
  date: ['data', 'date', 'data lancamento', 'data de lancamento', 'data da compra', 'dt'],
  description: [
    'descricao',
    'description',
    'historico',
    'title',
    'titulo',
    'lancamento',
    'estabelecimento',
    'memo',
  ],
  amount: ['valor', 'amount', 'valor (r$)', 'valor r$', 'quantia', 'value'],
} as const;

export interface CsvColumns {
  date: number;
  description: number;
  amount: number;
}

/** Finds the date, description and amount columns from a header row. */
export function detectCsvColumns(header: readonly string[]): CsvColumns | null {
  const folded = header.map((cell) => foldText(cell));
  const find = (names: readonly string[]) => folded.findIndex((cell) => names.includes(cell));
  const columns = {
    date: find(columnNames.date),
    description: find(columnNames.description),
    amount: find(columnNames.amount),
  };
  return Object.values(columns).every((index) => index >= 0) ? columns : null;
}

export interface CsvOptions {
  /** Flip every sign, for card exports that list purchases as positive amounts. */
  invertAmounts?: boolean;
}

/** Parses a bank CSV export with a header row (Nubank, Inter, generic layouts). */
export function parseCsv(text: string, { invertAmounts = false }: CsvOptions = {}): ImportResult {
  const records = parseCsvRecords(text);
  const [header, ...data] = records;
  if (!header) throw new ImportFormatError('EMPTY');
  const columns = detectCsvColumns(header);
  if (!columns) throw new ImportFormatError('MISSING_COLUMNS');

  const rows: ImportedRow[] = [];
  const problems: ImportProblem[] = [];
  data.forEach((record, index) => {
    const line = index + 2;
    const date = parseDateText(record[columns.date] ?? '');
    const amount = parseAmountText(record[columns.amount] ?? '');
    const description = (record[columns.description] ?? '').replace(/\s+/g, ' ').trim();
    if (!date) return problems.push({ line, code: 'INVALID_DATE' });
    if (amount === null) return problems.push({ line, code: 'INVALID_AMOUNT' });
    if (!description) return problems.push({ line, code: 'MISSING_DESCRIPTION' });
    const amountCents = invertAmounts ? negateCents(amount) : amount;
    rows.push({
      externalId: fallbackId(date, amountCents, description),
      date,
      amountCents,
      description,
      line,
    });
    return undefined;
  });
  return { format: 'CSV', rows: dedupeIds(rows), problems };
}

/** Parses OFX or CSV, whichever the content is. */
export function parseStatement(text: string, options: CsvOptions = {}): ImportResult {
  return looksLikeOfx(text) ? parseOfx(text) : parseCsv(text, options);
}

/** Content-based id for files without transaction ids. */
function fallbackId(date: DateOnly, amountCents: Cents, description: string): string {
  return `row:${date}:${String(amountCents)}:${foldText(description).slice(0, 80)}`;
}

/**
 * Two identical rows in one file (two coffees, same day, same price) are both real: the second
 * gets "#2", so a re-import still matches each one.
 */
function dedupeIds(rows: ImportedRow[]): ImportedRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const count = (seen.get(row.externalId) ?? 0) + 1;
    seen.set(row.externalId, count);
    return count === 1 ? row : { ...row, externalId: `${row.externalId}#${String(count)}` };
  });
}
