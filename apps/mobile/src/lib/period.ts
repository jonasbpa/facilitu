import { type Period, periodToSearch } from '@facilitu/domain';

/** The period as route params (strings only); unused keys are cleared. */
export function periodParams(period: Period): {
  month: string | undefined;
  year: string | undefined;
  from: string | undefined;
  to: string | undefined;
} {
  const search = periodToSearch(period);
  return { ...search, year: search.year === undefined ? undefined : String(search.year) };
}
