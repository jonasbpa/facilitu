/** Phone navigation, as in the Android app: five tab screens, every other one stacked on top. */

export type TabTo = '/' | '/transactions' | '/cards' | '/plan' | '/more';

const tabRoots = new Set<string>(['/', '/transactions', '/cards', '/plan', '/more']);

/** The hub each inner screen came from, for a back button on a page opened directly. */
const parents: [prefix: string, parent: TabTo][] = [
  ['/cards/', '/cards'],
  ['/budgets', '/plan'],
  ['/goals', '/plan'],
  ['/forecast', '/plan'],
  ['/net-worth', '/plan'],
  ['/report', '/plan'],
  ['/irpf', '/plan'],
  ['/assistant', '/plan'],
  ['/accounts', '/more'],
  ['/categories', '/more'],
  ['/import', '/more'],
  ['/settings', '/more'],
];

export function normalize(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/** The five tab screens show the tab bar; every other screen is stacked on top, like the app. */
export function isTabRoot(pathname: string) {
  return tabRoots.has(normalize(pathname));
}

/** Shown until the page renders its own heading, e.g. while its data loads. */
const titles = [
  ['/transactions', 'nav.transactions'],
  ['/cards', 'nav.cards'],
  ['/plan', 'mobile.plan'],
  ['/more', 'mobile.more'],
  ['/budgets', 'nav.budgets'],
  ['/goals', 'nav.goals'],
  ['/forecast', 'nav.forecast'],
  ['/net-worth', 'nav.netWorth'],
  ['/report', 'nav.report'],
  ['/irpf', 'nav.irpf'],
  ['/assistant', 'nav.assistant'],
  ['/accounts', 'nav.accounts'],
  ['/categories', 'nav.categories'],
  ['/import', 'nav.import'],
  ['/settings', 'nav.settings'],
  ['/notifications', 'nav.notifications'],
] as const satisfies readonly (readonly [prefix: string, key: string])[];

export type TitleKey = (typeof titles)[number][1] | 'nav.overview';

export function fallbackTitle(pathname: string): TitleKey {
  return titles.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? 'nav.overview';
}

export function parentOf(pathname: string): TabTo {
  return parents.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? '/';
}
