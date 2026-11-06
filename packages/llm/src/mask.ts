const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Six or more digits, with the separators CPFs, CNPJs, phones and account numbers use. */
const LONG_NUMBER = /\d(?:[\s./-]?\d){5,}/g;

/**
 * Bank descriptions often carry a counterparty's CPF, Pix key or account number. None of that helps
 * an LLM answer a question or pick a category, so it stays home.
 */
export function maskSensitive(text: string): string {
  return text.replace(EMAIL, '***').replace(LONG_NUMBER, '***');
}
