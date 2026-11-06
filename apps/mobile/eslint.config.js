import { createConfig } from '@facilitu/config/eslint';

export default [
  ...createConfig({
    tsconfigRootDir: import.meta.dirname,
    react: true,
    ignores: ['.expo/**', 'metro.config.cjs', 'expo-env.d.ts', 'app.config.ts', 'plugins/**'],
  }),
  {
    // Expo Router route files default-export a screen and may also export layout settings.
    files: ['src/app/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
];
