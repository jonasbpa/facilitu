import { createI18n } from '@facilitoo/i18n';
import { initReactI18next } from 'react-i18next';

/** React escapes rendered text itself, so i18next's HTML escaping is turned off here. */
export const i18n = createI18n({ plugins: [initReactI18next], escapeValue: false });
