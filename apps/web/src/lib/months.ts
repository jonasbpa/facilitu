import { todayIn } from '@facilitoo/domain';

/** The current month in the household's time zone, as `YYYY-MM`. */
export function thisMonth(now = new Date()): string {
  return todayIn('America/Sao_Paulo', now).slice(0, 7);
}

/** First and last calendar day of a `YYYY-MM` month. */
export function monthRange(month: string): { from: string; to: string } {
  const [year = 0, monthNumber = 1] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
