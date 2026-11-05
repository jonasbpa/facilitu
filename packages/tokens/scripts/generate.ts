/**
 * Writes the token artifacts from tokens.json:
 *   src/generated/tokens.ts   typed constants and React Native themes (compiled by tsc)
 *   dist/css/tokens.css       CSS custom properties, light and dark
 *   dist/css/theme.css        Tailwind CSS v4 @theme mapping
 *
 * Runs on Node's built-in TypeScript type stripping: `node scripts/generate.ts`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateCss,
  generateTailwindTheme,
  generateTypeScript,
  parseTokenSource,
} from '../src/generator.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = parseTokenSource(JSON.parse(await readFile(join(root, 'tokens.json'), 'utf8')));

const outputs: Record<string, string> = {
  'src/generated/tokens.ts': generateTypeScript(source),
  'dist/css/tokens.css': generateCss(source),
  'dist/css/theme.css': generateTailwindTheme(source),
};

for (const [path, content] of Object.entries(outputs)) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}
