import { describe, expect, it } from 'vitest';

import {
  ImportFormatError,
  parseAmountText,
  parseCsv,
  parseCsvRecords,
  parseDateText,
  parseOfx,
  parseStatement,
} from './imports.js';

describe('parseAmountText', () => {
  it.each([
    ['1.234,56', 123456],
    ['-89,90', -8990],
    ['-89.90', -8990],
    ['R$ -1.234,56', -123456],
    ['1,234.56', 123456],
    ['(10,00)', -1000],
    ['10,00-', -1000],
    ['+5', 500],
    ['1234', 123400],
    ['1.234', 123400],
    ['0,5', 50],
    ['-0,00', 0],
  ])('reads %s as %d cents', (text, cents) => {
    expect(parseAmountText(text)).toBe(cents);
  });

  it('rejects text that is not an amount', () => {
    expect(parseAmountText('abc')).toBeNull();
    expect(parseAmountText('')).toBeNull();
    expect(parseAmountText('1,234,5')).toBeNull();
  });
});

describe('parseDateText', () => {
  it('reads Brazilian, ISO and OFX dates', () => {
    expect(parseDateText('04/11/2026')).toBe('2026-11-04');
    expect(parseDateText('4/1/26')).toBe('2026-01-04');
    expect(parseDateText('2026-11-04')).toBe('2026-11-04');
    expect(parseDateText('20261104120000[-3:BRT]')).toBe('2026-11-04');
    expect(parseDateText('31/02/2026')).toBeNull();
  });
});

const sgml = `OFXHEADER:100
DATA:OFXSGML
CHARSET:1252

<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261103100000[-3:BRT]
<TRNAMT>-89.90
<FITID>abc-1
<MEMO>COMPRA PADARIA PÃO &amp; CIA
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261105
<TRNAMT>3200,00
<FITID>abc-2
<NAME>SALARIO
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>nope
<TRNAMT>-1
<MEMO>X
</STMTTRN>
</BANKTRANLIST>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

describe('parseOfx', () => {
  it('reads SGML statements with ids, signs and entities', () => {
    const result = parseOfx(sgml);
    expect(result.format).toBe('OFX');
    expect(result.rows).toEqual([
      {
        externalId: 'ofx:abc-1',
        date: '2026-11-03',
        amountCents: -8990,
        description: 'COMPRA PADARIA PÃO & CIA',
        line: 1,
      },
      {
        externalId: 'ofx:abc-2',
        date: '2026-11-05',
        amountCents: 320000,
        description: 'SALARIO',
        line: 2,
      },
    ]);
    expect(result.problems).toEqual([{ line: 3, code: 'INVALID_DATE' }]);
  });

  it('reads the XML flavour', () => {
    const xml =
      '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><STMTTRN><DTPOSTED>20261101</DTPOSTED><TRNAMT>-10.00</TRNAMT><FITID>1</FITID><NAME>Uber</NAME></STMTTRN></OFX>';
    expect(parseOfx(xml).rows[0]).toMatchObject({ externalId: 'ofx:1', amountCents: -1000 });
  });
});

describe('CSV', () => {
  it('handles quotes, escaped quotes, CRLF and semicolons', () => {
    expect(parseCsvRecords('a;"b;c";"say ""hi"""\r\n1;2;3\r\n')).toEqual([
      ['a', 'b;c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });

  it('reads a Nubank account export', () => {
    const csv =
      'Data,Valor,Identificador,Descrição\n03/11/2026,-89.90,id1,Compra no débito - Padaria\n03/11/2026,-89.90,id2,Compra no débito - Padaria\n05/11/2026,3200.00,id3,Transferência recebida';
    const result = parseCsv(csv);
    expect(result.rows.map((row) => row.amountCents)).toEqual([-8990, -8990, 320000]);
    // Two identical rows stay two rows, with stable distinct ids.
    expect(result.rows[1]?.externalId).toBe(`${result.rows[0]?.externalId ?? ''}#2`);
  });

  it('flips card exports that list purchases as positive', () => {
    const csv =
      'date,title,amount\n2026-11-02,Netflix,55.90\n2026-11-03,Pagamento recebido,-500.00';
    expect(parseCsv(csv, { invertAmounts: true }).rows.map((row) => row.amountCents)).toEqual([
      -5590, 50000,
    ]);
  });

  it('reports bad rows and unknown layouts', () => {
    const result = parseCsv(
      'Data;Histórico;Valor\nontem;Café;-5,00\n01/11/2026;;-5,00\n01/11/2026;Café;x',
    );
    expect(result.problems.map((problem) => problem.code)).toEqual([
      'INVALID_DATE',
      'MISSING_DESCRIPTION',
      'INVALID_AMOUNT',
    ]);
    expect(() => parseCsv('foo,bar\n1,2')).toThrow(ImportFormatError);
  });

  it('detects the format', () => {
    expect(parseStatement(sgml).format).toBe('OFX');
    expect(parseStatement('Data;Descrição;Valor\n01/11/2026;Café;-5,00').format).toBe('CSV');
  });
});
