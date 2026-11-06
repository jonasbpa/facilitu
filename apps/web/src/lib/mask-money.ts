const MONEY = /(?:[-−+]\s?)?R\$\s?[\d.]*\d(?:,\d{1,2})?/g;

/** "Ocultar valores" for text the assistant wrote: amounts in a sentence hide like any `Amount`. */
export function maskMoneyInText(text: string, hiddenAmount: string): string {
  return text.replace(MONEY, hiddenAmount);
}
