import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { ApiStatus } from '../components/ApiStatus';

export const Route = createFileRoute('/')({
  component: Home,
});

function Home() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-8 px-4 py-8">
      <header className="flex flex-col gap-2">
        {/* Wordmark until a logo exists: Bricolage Grotesque 700 in brand. */}
        <h1 className="font-display text-display-balance font-bold text-brand">{t('app.name')}</h1>
        <p className="text-ink-muted">{t('app.tagline')}</p>
      </header>
      <section className="rounded-md border border-line bg-surface-raised p-4">
        <ApiStatus />
      </section>
    </main>
  );
}
