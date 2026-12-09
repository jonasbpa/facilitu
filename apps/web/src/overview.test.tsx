import { accountsQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Account, Transaction, TransactionQuery } from '@facilitu/contracts';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from './api';
import { i18n } from './i18n';
import { Route as OverviewRoute } from './routes/_app/index';

const uuid = (last: number) => `01890a5d-ac96-774b-bcce-${String(last).padStart(12, '0')}`;

const ACCOUNT: Account = {
  id: uuid(3),
  name: 'Conta exemplo',
  type: 'CHECKING',
  source: 'MANUAL',
  institutionName: null,
  number: null,
  balanceCents: 0,
  balanceUpdatedAt: null,
  creditLimitCents: null,
  availableCreditCents: null,
  closingDay: null,
  dueDay: null,
  visibility: 'SHARED',
  ownerId: uuid(1),
  ownerName: 'Ana',
  connectionId: null,
  archived: false,
};

const uncategorized = (id: number, date: string): Transaction => ({
  id: uuid(id),
  accountId: ACCOUNT.id,
  source: 'MANUAL',
  date,
  amountCents: -1000,
  status: 'POSTED',
  description: `Compra ${id}`,
  descriptionRaw: `Compra ${id}`,
  merchantName: null,
  categoryId: null,
  categorySource: null,
  notes: null,
  tags: [],
  ignored: false,
  taxDeductible: null,
  spentById: null,
  transferPairId: null,
  parentId: null,
  isSplit: false,
  installmentNumber: null,
  totalInstallments: null,
});

/** Today is in December: one uncategorized entry there, two in October, none in November. */
const ROWS = [
  uncategorized(10, '2026-12-01'),
  uncategorized(11, '2026-10-31'),
  uncategorized(12, '2026-10-01'),
  { ...uncategorized(13, '2026-11-30'), categoryId: uuid(4) },
  { ...uncategorized(14, '2026-10-15'), categoryId: uuid(4) },
];

const pending = () => new Promise<never>(() => undefined);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T12:00:00Z') });
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  // Whatever the banner does not depend on stays loading.
  vi.stubGlobal('fetch', vi.fn(pending));
  vi.spyOn(apiClient, 'listTransactions').mockImplementation((query: TransactionQuery = {}) => {
    const items = ROWS.filter(
      (row) =>
        (!query.from || row.date >= query.from) &&
        (!query.to || row.date <= query.to) &&
        (query.categoryId !== 'none' || row.categoryId === null),
    );
    return Promise.resolve({
      items: items.slice(0, query.limit),
      nextCursor: null,
      totals: { inCents: 0, outCents: -1000 * items.length, count: items.length },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Query results reach React in the same microtask run, so `act` covers them without a timer.
notifyManager.setScheduler(queueMicrotask);

/** The overview alone: the app shell around it is most of the render and plays no part here. */
const rootRoute = createRootRoute();
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: '_app' });
const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    OverviewRoute.update({ id: '/', path: '/', getParentRoute: () => appRoute } as never),
  ]),
]);

/** Waits for the page's two statement requests themselves, however long the machine takes. */
async function settle(queryClient: QueryClient) {
  const queries = queryClient
    .getQueryCache()
    .findAll({ queryKey: queryKeys.transactions(), type: 'active' });
  await act(async () => {
    for (const query of queries) await query.promise;
  });
  // Recent entries and the uncategorized count: a missing banner means zero, not "still loading".
  expect(queries.map((query) => query.state.status)).toEqual(['success', 'success']);
}

async function openOverview(url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(accountsQueryOptions(apiClient).queryKey, [ACCOUNT]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await settle(queryClient);
  screen.getByText('Últimos lançamentos');
  return {
    async select(month: string) {
      await act(() => router.navigate({ to: '/', search: { month } as never }));
      await settle(queryClient);
    },
  };
}

const banner = () => screen.queryByText(/sem categoria\./);
const reviewLink = () => {
  const notice = banner();
  if (!notice) throw new Error('expected the uncategorized banner');
  const href = within(notice).getByRole('link', { name: 'Revisar' }).getAttribute('href');
  return Object.fromEntries(new URL(href ?? '', 'http://localhost').searchParams);
};

describe('uncategorized banner of the overview', () => {
  it('stays away in a month without uncategorized entries, whatever today’s month has', async () => {
    await openOverview('/?month=2026-11');
    expect(banner()).toBeNull();
  });

  it('counts the selected month and opens that month to review', async () => {
    await openOverview('/?month=2026-10');
    expect(banner()?.textContent).toContain('2 lançamentos deste mês estão sem categoria.');
    expect(reviewLink()).toEqual({ month: '2026-10', categoryId: 'none' });
  });

  it('counts the current month when none is selected', async () => {
    await openOverview('/');
    expect(banner()?.textContent).toContain('1 lançamento deste mês está sem categoria.');
    expect(reviewLink()).toEqual({ month: '2026-12', categoryId: 'none' });
  });

  it('follows a change of month instead of keeping the previous count', async () => {
    const overview = await openOverview('/');
    expect(banner()?.textContent).toContain('1 lançamento ');
    await overview.select('2026-11');
    expect(banner()).toBeNull();
    await overview.select('2026-10');
    expect(banner()?.textContent).toContain('2 lançamentos ');
  });

  it('covers a whole year or span and says so', async () => {
    await openOverview('/?year=2026');
    expect(banner()?.textContent).toContain('3 lançamentos deste período estão sem categoria.');
    expect(reviewLink()).toEqual({ year: '2026', categoryId: 'none' });
    cleanup();
    await openOverview('/?from=2026-10-15&to=2026-11-15');
    expect(banner()?.textContent).toContain('1 lançamento deste período está sem categoria.');
    expect(reviewLink()).toEqual({ from: '2026-10-15', to: '2026-11-15', categoryId: 'none' });
  });
});
