/** Lowercase, without accents, single spaces: the form rules and merchant keys compare. */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const INSTALLMENT_SUFFIX = /\s*(?:-\s*)?(?:parc(?:ela)?\.?\s*)?\(?\d{1,2}\s*\/\s*\d{1,2}\)?\s*$/i;
const CARD_MASK = /\s*\*{0,4}\d{4}\s*$/;

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/(^|[\s/*.-])(\p{L})/gu, (_, start: string, letter: string) => {
      return `${start}${letter.toUpperCase()}`;
    });
}

/**
 * Display description from a raw bank description: single spaces, no installment suffix
 * ("PARC 02/10", "2/10") or trailing card digits, and Title Case when the bank shouts.
 */
export function cleanDescription(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim();
  text = text.replace(INSTALLMENT_SUFFIX, '').replace(CARD_MASK, '').trim() || raw.trim();
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 3 && letters === letters.toUpperCase()) text = titleCase(text);
  return text;
}

/** Words that describe the payment, not the merchant. */
const NOISE = new Set([
  'pix',
  'enviado',
  'recebido',
  'transferencia',
  'compra',
  'no',
  'na',
  'debito',
  'credito',
  'cartao',
  'pagamento',
  'pag',
  'pgto',
  'de',
  'do',
  'da',
  'em',
  'ltda',
  'me',
  'sa',
  'eireli',
  'br',
  'com',
  'www',
]);

/**
 * Merchant identity used by merchant memory: "IFD*IFOOD COM AGENCIA DE RESTAURANTES" and
 * "iFood *Pedido 123" both become "ifood ...". Prefers the provider's merchant name.
 */
export function merchantKeyOf(description: string, merchantName?: string | null): string | null {
  const words = foldText(merchantName || description)
    .replace(/[a-z]{2,4}\*/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(' ')
    .filter((word) => word.length > 1 && !NOISE.has(word));
  const key = words.slice(0, 3).join(' ');
  return key.length >= 3 ? key : null;
}
