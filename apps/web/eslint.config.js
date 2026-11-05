import { createConfig } from '@facilitoo/config/eslint';

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname, react: true }),
  {
    // Route files export a `Route` object built from local components; the TanStack Router
    // plugin splits and hot-reloads them, so the fast-refresh export rule does not apply.
    files: ['src/routes/**/*.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
];
