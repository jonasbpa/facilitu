import { centsFromDb, type Prisma } from '@facilitu/db';
import { fromDateOnly, toDateOnly } from '@facilitu/domain';
import { createI18n } from '@facilitu/i18n';
import ExcelJS from 'exceljs';

/** A transaction as the export reads it: with account, category and who spent it. */
export type ExportRow = Prisma.TransactionGetPayload<{
  include: {
    account: { select: { name: true; ownerId: true } };
    category: true;
    spentBy: { select: { name: true } };
  };
}>;

/** One exported line, before it becomes CSV text or a spreadsheet row. */
export interface ExportRecord {
  date: string;
  account: string;
  description: string;
  category: string;
  amountCents: number;
  person: string;
  tags: string;
  notes: string;
}

const columns = [
  'date',
  'account',
  'description',
  'category',
  'amount',
  'person',
  'tags',
  'notes',
] as const;

/** Column titles from the `export` catalog (ADR 0007). */
export function exportHeader(): string[] {
  const { t } = createI18n({ escapeValue: false });
  return columns.map((column) => t(`export.${column}`));
}

export function toExportRecords(rows: readonly ExportRow[]): ExportRecord[] {
  const { t } = createI18n({ escapeValue: false });
  return rows.map((row) => ({
    date: toDateOnly(row.date),
    account: row.account.name,
    description: row.description,
    category: row.category
      ? (row.category.name ??
        (row.category.key ? String(t(`categories:${row.category.key}` as never)) : ''))
      : '',
    amountCents: centsFromDb(row.amountCents),
    person: row.spentBy?.name ?? '',
    tags: row.tags.join(', '),
    notes: row.notes ?? '',
  }));
}

/** One CSV cell, quoted when needed; formula-looking text is defused for spreadsheets. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d/.test(value) ? `'${value}` : value;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** "-1234,56": plain decimal with a comma, which pt-BR spreadsheets read as a number. */
export function csvAmount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const magnitude = Math.abs(cents);
  return `${sign}${String(Math.floor(magnitude / 100))},${String(magnitude % 100).padStart(2, '0')}`;
}

/** Semicolon-separated with a BOM and CRLF, so Excel in pt-BR opens it as columns. */
export function toCsv(records: readonly ExportRecord[]): string {
  const lines = records.map((record) => {
    const [year, month, day] = record.date.split('-');
    return [
      `${day ?? ''}/${month ?? ''}/${year ?? ''}`,
      record.account,
      record.description,
      record.category,
      csvAmount(record.amountCents),
      record.person,
      record.tags,
      record.notes,
    ]
      .map(csvCell)
      .join(';');
  });
  return `\uFEFF${[exportHeader().map(csvCell).join(';'), ...lines].join('\r\n')}\r\n`;
}

/**
 * An .xlsx workbook with real dates and numbers (not text), so sums and filters work. Strings
 * are written as values, never formulas, so a description cannot run as one.
 */
export async function toXlsx(records: readonly ExportRecord[], sheetName: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Facilitu';
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const header = exportHeader();
  sheet.columns = [
    { header: header[0], key: 'date', width: 12, style: { numFmt: 'dd/mm/yyyy' } },
    { header: header[1], key: 'account', width: 22 },
    { header: header[2], key: 'description', width: 40 },
    { header: header[3], key: 'category', width: 22 },
    { header: header[4], key: 'amount', width: 14, style: { numFmt: '#,##0.00' } },
    { header: header[5], key: 'person', width: 16 },
    { header: header[6], key: 'tags', width: 20 },
    { header: header[7], key: 'notes', width: 40 },
  ];
  sheet.getRow(1).font = { bold: true };
  for (const record of records) {
    sheet.addRow({
      date: fromDateOnly(record.date),
      account: record.account,
      description: record.description,
      category: record.category,
      amount: record.amountCents / 100,
      person: record.person,
      tags: record.tags,
      notes: record.notes,
    });
  }
  sheet.autoFilter = { from: 'A1', to: 'H1' };
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
