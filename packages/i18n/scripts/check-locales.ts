/**
 * Fails when a locale folder does not have exactly the same namespaces and keys as pt-BR, so a
 * missing translation is caught by `pnpm lint` and CI (ADR 0007).
 *
 * Runs on Node's built-in TypeScript type stripping: `node scripts/check-locales.ts`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const referenceLocale = 'pt-BR';

/** Flattens nested catalogs into dotted keys: `{ a: { b: 'x' } }` gives `['a.b']`. */
export function flattenKeys(catalog: unknown, prefix = ''): string[] {
  if (typeof catalog !== 'object' || catalog === null || Array.isArray(catalog)) {
    return prefix ? [prefix] : [];
  }
  return Object.entries(catalog).flatMap(([key, value]) =>
    flattenKeys(value, prefix ? `${prefix}.${key}` : key),
  );
}

export type Catalogs = Record<string, Record<string, unknown>>;

/** Compares every locale against the reference locale and lists the differences. */
export function compareCatalogs(locales: Record<string, Catalogs>): string[] {
  const reference = locales[referenceLocale];
  if (!reference) return [`missing reference locale ${referenceLocale}`];

  const problems: string[] = [];
  for (const [locale, catalogs] of Object.entries(locales)) {
    if (locale === referenceLocale) continue;
    const namespaces = new Set([...Object.keys(reference), ...Object.keys(catalogs)]);
    for (const namespace of [...namespaces].sort()) {
      const expected = reference[namespace];
      const actual = catalogs[namespace];
      if (!expected) {
        problems.push(`${locale}/${namespace}.json does not exist in ${referenceLocale}`);
        continue;
      }
      if (!actual) {
        problems.push(`${locale}/${namespace}.json is missing`);
        continue;
      }
      const expectedKeys = new Set(flattenKeys(expected));
      const actualKeys = new Set(flattenKeys(actual));
      for (const key of expectedKeys) {
        if (!actualKeys.has(key)) problems.push(`${locale}/${namespace}.json is missing "${key}"`);
      }
      for (const key of actualKeys) {
        if (!expectedKeys.has(key)) problems.push(`${locale}/${namespace}.json has extra "${key}"`);
      }
    }
  }
  return problems;
}

export async function readLocales(localesDir: string): Promise<Record<string, Catalogs>> {
  const locales: Record<string, Catalogs> = {};
  for (const entry of await readdir(localesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const catalogs: Catalogs = {};
    for (const file of await readdir(join(localesDir, entry.name))) {
      if (!file.endsWith('.json')) continue;
      const content = await readFile(join(localesDir, entry.name, file), 'utf8');
      catalogs[file.slice(0, -'.json'.length)] = JSON.parse(content) as Record<string, unknown>;
    }
    locales[entry.name] = catalogs;
  }
  return locales;
}

if (import.meta.main) {
  const localesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'locales');
  const locales = await readLocales(localesDir);
  const problems = compareCatalogs(locales);
  if (problems.length > 0) {
    process.stderr.write(`Locale check failed:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `Locale check passed: ${Object.keys(locales).sort().join(', ')} match ${referenceLocale}.\n`,
  );
}
