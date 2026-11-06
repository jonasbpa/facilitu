import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { csvAmount, csvCell, type ExportRecord, toCsv, toXlsx } from './export.js';

const record: ExportRecord = {
  date: '2026-11-03',
  account: 'Conta; Nubank',
  description: '=HYPERLINK("x")',
  category: 'Mercado',
  amountCents: -123456,
  person: 'Ana',
  tags: 'casa, feira',
  notes: '',
};

describe('transaction export', () => {
  it('formats pt-BR CSV cells and amounts', () => {
    expect(csvAmount(-123456)).toBe('-1234,56');
    expect(csvAmount(5)).toBe('0,05');
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('-12,50')).toBe('-12,50');
    expect(csvCell('@cmd')).toBe("'@cmd");
  });

  it('writes a CSV with a BOM, a translated header and CRLF', () => {
    const [header, line] = toCsv([record])
      .replace(/^\uFEFF/, '')
      .split('\r\n');
    expect(header).toBe('Data;Conta;Descrição;Categoria;Valor;Pessoa;Tags;Observações');
    expect(line).toBe(
      `03/11/2026;"Conta; Nubank";"'=HYPERLINK(""x"")";Mercado;-1234,56;Ana;casa, feira;`,
    );
  });

  it('writes an xlsx with real dates and numbers and no formulas', async () => {
    const buffer = await toXlsx([record], 'Lançamentos');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet('Lançamentos');
    expect(sheet?.getRow(1).getCell(1).value).toBe('Data');
    const row = sheet?.getRow(2);
    expect(row?.getCell(1).value).toEqual(new Date('2026-11-03T00:00:00.000Z'));
    expect(row?.getCell(3).value).toBe('=HYPERLINK("x")');
    expect(row?.getCell(3).type).toBe(ExcelJS.ValueType.String);
    expect(row?.getCell(5).value).toBe(-1234.56);
    expect(row?.getCell(5).numFmt).toBe('#,##0.00');
  });
});
