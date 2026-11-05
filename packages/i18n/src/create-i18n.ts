import i18next, { type i18n, type Module } from 'i18next';

import {
  defaultLocale,
  defaultNamespace,
  type Locale,
  namespaces,
  resources,
  supportedLocales,
} from './resources.js';

export interface CreateI18nOptions {
  locale?: Locale;
  /** i18next plugins, e.g. `initReactI18next` on web and mobile. */
  plugins?: Module[];
  /**
   * HTML-escape interpolated values. Keep the default (`true`) for server-rendered HTML such as
   * emails; React and React Native escape on their own, so pass `false` there.
   */
  escapeValue?: boolean;
}

/**
 * Creates an isolated i18next instance with every catalog bundled, so it is ready synchronously
 * and behaves the same in the browser, React Native and Node.
 */
export function createI18n({
  locale = defaultLocale,
  plugins = [],
  escapeValue = true,
}: CreateI18nOptions = {}): i18n {
  const instance = i18next.createInstance();
  for (const plugin of plugins) {
    instance.use(plugin);
  }
  void instance.init({
    resources,
    lng: locale,
    fallbackLng: defaultLocale,
    supportedLngs: supportedLocales,
    ns: namespaces,
    defaultNS: defaultNamespace,
    initAsync: false,
    returnNull: false,
    interpolation: { escapeValue },
  });
  return instance;
}
