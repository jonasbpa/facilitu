// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

/**
 * @typedef {object} FacilitooEslintOptions
 * @property {string} tsconfigRootDir Directory of the package being linted (pass `import.meta.dirname`).
 * @property {boolean} [react] Enable React hooks and fast-refresh rules.
 * @property {string[]} [ignores] Extra glob patterns to ignore.
 */

/**
 * Shared flat config: type-aware typescript-eslint rules for every package,
 * plus React rules for packages that render UI.
 *
 * @param {FacilitooEslintOptions} options
 */
export function createConfig({ tsconfigRootDir, react = false, ignores = [] }) {
  return defineConfig(
    {
      ignores: [
        '**/dist/**',
        '**/coverage/**',
        '**/generated/**',
        '**/*.gen.ts',
        '**/.turbo/**',
        ...ignores,
      ],
    },
    js.configs.recommended,
    tseslint.configs.recommendedTypeChecked,
    {
      languageOptions: {
        parserOptions: {
          projectService: true,
          tsconfigRootDir,
        },
      },
      linterOptions: {
        reportUnusedDisableDirectives: 'error',
      },
      rules: {
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { fixStyle: 'inline-type-imports' },
        ],
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
        '@typescript-eslint/switch-exhaustiveness-check': [
          'error',
          { considerDefaultExhaustiveForUnions: true },
        ],
        eqeqeq: ['error', 'always'],
        'no-console': 'error',
      },
    },
    {
      // Plain JS files (configs, repo scripts) run on Node and are not part of any tsconfig.
      files: ['**/*.{js,mjs,cjs}'],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: {
        globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
      },
      rules: { 'no-console': 'off' },
    },
    react
      ? [
          reactHooks.configs.flat['recommended-latest'],
          {
            files: ['**/*.tsx'],
            extends: [reactRefresh.configs.vite],
          },
        ]
      : [],
  );
}
