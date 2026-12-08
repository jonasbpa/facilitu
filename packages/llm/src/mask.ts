/** Six or more digits, with the separators CPFs, CNPJs, phones and account numbers use. */
const LONG_NUMBER = /\d(?:[\s./-]?\d){5,}/g;

/** `[\w-]`, the characters of a domain label. */
function isLabelChar(char: string): boolean {
  return /^[\w-]$/.test(char);
}

/** `[\w.+-]`, the characters of an email's local part. */
function isLocalChar(char: string): boolean {
  return char === '.' || char === '+' || isLabelChar(char);
}

/** End of `[\w-]+(?:\.[\w-]+)+` starting at `from`, or -1 when there is no such domain. */
function domainEnd(text: string, from: number): number {
  let labels = 0;
  let end = from;
  let next = from;
  for (;;) {
    let index = next;
    while (index < text.length && isLabelChar(text.charAt(index))) index += 1;
    if (index === next) break;
    labels += 1;
    end = index;
    if (text.charAt(index) !== '.') break;
    next = index + 1;
  }
  return labels >= 2 ? end : -1;
}

/**
 * Same matches as `/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g`, found by scanning out from each `@`. The regex
 * rescans a run of local-part characters once per start position, which is quadratic on input such
 * as a long run of `+`; this pass reads each character a bounded number of times.
 */
function maskEmails(text: string): string {
  let output = '';
  let copied = 0;
  let at = text.indexOf('@');
  while (at !== -1) {
    let start = at;
    while (start > copied && isLocalChar(text.charAt(start - 1))) start -= 1;
    const end = start < at ? domainEnd(text, at + 1) : -1;
    if (end !== -1) {
      output += `${text.slice(copied, start)}***`;
      copied = end;
    }
    at = text.indexOf('@', Math.max(at + 1, copied));
  }
  return output + text.slice(copied);
}

/**
 * Bank descriptions often carry a counterparty's CPF, Pix key or account number. None of that helps
 * an LLM answer a question or pick a category, so it stays home.
 */
export function maskSensitive(text: string): string {
  return maskEmails(text).replace(LONG_NUMBER, '***');
}
