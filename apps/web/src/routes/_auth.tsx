import { createFileRoute, Outlet } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { ApiStatus } from '../components/ApiStatus';

/** Centered column for the signed-out pages, with the wordmark. */
export const Route = createFileRoute('/_auth')({
  component: AuthLayout,
});

function AuthLayout() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-8 px-4 py-8">
      <header className="flex flex-col gap-2">
        {/* Wordmark until a logo exists: Bricolage Grotesque 700 in brand. */}
        <p className="font-display text-display-title font-bold text-brand">{t('app.name')}</p>
        <p className="text-ink-muted">{t('app.tagline')}</p>
      </header>
      <section className="flex flex-col gap-6 rounded-lg border border-line bg-surface-raised p-6">
        <Outlet />
      </section>
      <footer className="px-1">
        <ApiStatus />
      </footer>
    </main>
  );
}
