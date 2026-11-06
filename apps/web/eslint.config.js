import { createConfig } from '@facilitoo/config/eslint';

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname, react: true }),
  {
    // Route files export a `Route` object built from local components; the TanStack Router
    // plugin splits and hot-reloads them, so the fast-refresh export rule does not apply.
    files: ['src/routes/**/*.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
      // TanStack Router's redirect() and notFound() are meant to be thrown.
      '@typescript-eslint/only-throw-error': [
        'error',
        { allow: [{ from: 'package', package: '@tanstack/router-core', name: 'Redirect' }] },
      ],
    },
  },
];
