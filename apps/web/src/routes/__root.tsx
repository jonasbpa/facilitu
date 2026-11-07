import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Link, Outlet } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
});

function Message({ title, description }: { title: string; description: string }) {
  return (
    <>
      <h1 className="text-heading">{title}</h1>
      <p className="text-ink-muted">{description}</p>
    </>
  );
}

function NotFound() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <main className="mx-auto flex min-h-(--app-height) max-w-md flex-col justify-center gap-4 px-4">
      <Message title={t('notFound.title')} description={t('notFound.description')} />
      <Link
        to="/"
        className="rounded-sm text-brand underline underline-offset-4 focus-visible:shadow-focus-ring focus-visible:outline-none"
      >
        {t('notFound.action')}
      </Link>
    </main>
  );
}

function RouteError() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <main className="mx-auto flex min-h-(--app-height) max-w-md flex-col justify-center gap-4 px-4">
      <Message title={t('routeError.title')} description={t('routeError.description')} />
    </main>
  );
}
