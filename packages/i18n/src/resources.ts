import common from './locales/pt-BR/common.json' with { type: 'json' };
import errors from './locales/pt-BR/errors.json' with { type: 'json' };

/** pt-BR is the default and, for now, the only complete locale (ADR 0007). */
export const defaultLocale = 'pt-BR';
export const supportedLocales = ['pt-BR'] as const;
export type Locale = (typeof supportedLocales)[number];

export const namespaces = ['common', 'errors'] as const;
export type Namespace = (typeof namespaces)[number];
export const defaultNamespace = 'common' satisfies Namespace;

export const resources = {
  'pt-BR': { common, errors },
} as const satisfies Record<Locale, Record<Namespace, object>>;

/** Typed keys for `t()` everywhere `@facilitoo/i18n` is imported (web, mobile, server). */
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNamespace;
    resources: (typeof resources)['pt-BR'];
    returnNull: false;
  }
}
