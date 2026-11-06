import { describe, expect, it } from 'vitest';

import tokensJson from '../tokens.json' with { type: 'json' };
import {
  buildNativeThemes,
  fontStack,
  generateCss,
  generateTailwindTheme,
  generateTypeScript,
  parseTokenSource,
  resolveColor,
  type TokenSource,
} from './generator.js';

const source = parseTokenSource(tokensJson);

function minimal(overrides: Partial<Record<keyof TokenSource, unknown>> = {}): unknown {
  return {
    color: {
      brand: { light: '#0b6b4f', dark: '#3dbb8c' },
      link: { light: '{color.brand}', dark: '{color.brand}' },
    },
    font: { display: ['Display', 'sans-serif'], sans: ['Sans', 'system-ui'] },
    typography: {
      body: { family: 'sans', size: 15, lineHeight: 22, weight: 400, letterSpacing: 0 },
    },
    space: { '1': 4 },
    radius: { md: 10 },
    shadow: { lg: { light: '0 1px 2px #000', dark: '0 1px 2px #000' } },
    ...overrides,
  };
}

describe('tokens.json', () => {
  it('matches the values in docs/design-system.md', () => {
    expect(Object.keys(source.color)).toHaveLength(26);
    expect(source.color.surface).toMatchObject({ light: '#f4f7f3', dark: '#0e1512' });
    expect(source.color.brand).toMatchObject({ light: '#0b6b4f', dark: '#3dbb8c' });
    expect(source.color['on-danger']).toMatchObject({ light: '#ffffff', dark: '#1c0705' });
    expect(source.color['cat-6']).toMatchObject({ light: '#be185d', dark: '#e0609f' });
    expect(source.typography['display-balance']).toMatchObject({
      family: 'display',
      size: 40,
      lineHeight: 44,
      weight: 700,
      letterSpacing: -0.02,
    });
    expect(source.space).toEqual({ '1': 4, '2': 8, '3': 12, '4': 16, '6': 24, '8': 32 });
    expect(source.radius).toEqual({ sm: 6, md: 10, lg: 16, full: 9999 });
    expect(source.shadow['focus-ring']?.dark).toBe('0 0 0 2px #0e1512, 0 0 0 4px #3dbb8c');
  });

  it('resolves link to brand in both themes', () => {
    expect(resolveColor(source, 'link', 'light')).toBe('#0b6b4f');
    expect(resolveColor(source, 'link', 'dark')).toBe('#3dbb8c');
  });
});

describe('parseTokenSource', () => {
  it('accepts a minimal source', () => {
    expect(() => parseTokenSource(minimal())).not.toThrow();
  });

  it('rejects colors that are not hex', () => {
    expect(() =>
      parseTokenSource(minimal({ color: { brand: { light: 'green', dark: '#000' } } })),
    ).toThrow(/hex color/);
  });

  it('rejects unknown and circular references', () => {
    expect(() =>
      parseTokenSource(minimal({ color: { link: { light: '{color.nope}', dark: '#000' } } })),
    ).toThrow(/unknown color reference/);
    expect(() =>
      parseTokenSource(
        minimal({
          color: {
            a: { light: '{color.b}', dark: '#000' },
            b: { light: '{color.a}', dark: '#000' },
          },
        }),
      ),
    ).toThrow(/circular/);
  });

  it('rejects names that are not kebab-case', () => {
    expect(() =>
      parseTokenSource(minimal({ color: { Brand: { light: '#000', dark: '#000' } } })),
    ).toThrow(/kebab-case/);
  });

  it('rejects missing themes and bad numbers', () => {
    expect(() => parseTokenSource(minimal({ color: { brand: { light: '#000' } } }))).toThrow(
      /"light" and "dark"/,
    );
    expect(() => parseTokenSource(minimal({ space: { '1': -4 } }))).toThrow(/non-negative/);
    expect(() =>
      parseTokenSource(
        minimal({
          typography: {
            body: { family: 'serif', size: 1, lineHeight: 1, weight: 1, letterSpacing: 0 },
          },
        }),
      ),
    ).toThrow(/family/);
  });
});

describe('fontStack', () => {
  it('quotes family names and leaves generic families bare', () => {
    expect(
      fontStack(['IBM Plex Sans', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif']),
    ).toBe('"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif');
  });
});

describe('generateCss', () => {
  const css = generateCss(source);

  it('puts light values on :root', () => {
    const root = css.slice(css.indexOf(':root {'), css.indexOf('}'));
    expect(root).toContain('color-scheme: light;');
    expect(root).toContain('--fc-surface: #f4f7f3;');
    expect(root).toContain('--fc-link: var(--fc-brand);');
    expect(root).toContain('--fc-shadow-lg: 0 4px 8px #13221b12, 0 16px 32px -4px #13221b24;');
    expect(root).toContain('--fc-radius-md: 10px;');
    expect(root).toContain('--fc-space-4: 16px;');
    expect(root).toContain('--fc-text-caption-letter-spacing: 0.04em;');
    expect(root).toContain(
      '--fc-font-display: "Bricolage Grotesque", "IBM Plex Sans", system-ui, sans-serif;',
    );
  });

  it('follows the system dark preference unless light is forced', () => {
    expect(css).toMatch(
      /@media \(prefers-color-scheme: dark\) \{\n {2}:root:not\(\[data-theme="light"\]\) \{\n {4}color-scheme: dark;\n {4}--fc-surface: #0e1512;/,
    );
  });

  it('can force dark with data-theme', () => {
    expect(css).toMatch(
      /:root\[data-theme="dark"\] \{\n {2}color-scheme: dark;\n {2}--fc-surface: #0e1512;/,
    );
  });

  it('declares every color in every theme block', () => {
    const count = (needle: string) => css.split(needle).length - 1;
    for (const name of Object.keys(source.color)) {
      expect(count(`--fc-${name}:`)).toBe(3);
    }
  });

  it('has no DOM or JavaScript in it', () => {
    expect(css).not.toMatch(/document|window/);
  });
});

describe('generateTailwindTheme', () => {
  const theme = generateTailwindTheme(source);

  it('clears Tailwind defaults so only tokens exist', () => {
    expect(theme).toContain('--color-*: initial;');
    expect(theme).toContain('--radius-*: initial;');
    expect(theme).toContain('--shadow-*: initial;');
  });

  it('maps utilities to the token variables', () => {
    expect(theme).toContain('@theme inline {');
    expect(theme).toContain('--color-surface: var(--fc-surface);');
    expect(theme).toContain('--color-ink: var(--fc-ink);');
    expect(theme).toContain('--color-brand: var(--fc-brand);');
    expect(theme).toContain('--radius-md: var(--fc-radius-md);');
    expect(theme).toContain('--shadow-focus-ring: var(--fc-shadow-focus-ring);');
    expect(theme).toContain('--font-display: var(--fc-font-display);');
    expect(theme).toContain('--text-body: var(--fc-text-body-size);');
    expect(theme).toContain('--text-body--line-height: var(--fc-text-body-line-height);');
  });
});

describe('native themes', () => {
  const themes = buildNativeThemes(source) as Record<
    'light' | 'dark',
    {
      colors: Record<string, string>;
      typography: Record<string, Record<string, unknown>>;
      radius: Record<string, number>;
      space: Record<string, number>;
    }
  >;

  it('uses resolved colors with camelCase keys', () => {
    expect(themes.light.colors.surfaceRaised).toBe('#ffffff');
    expect(themes.dark.colors.surfaceRaised).toBe('#151f1a');
    expect(themes.dark.colors.link).toBe('#3dbb8c');
    for (const value of Object.values(themes.light.colors)) {
      expect(value).toMatch(/^#[0-9a-f]+$/);
    }
  });

  it('converts type styles to React Native text styles', () => {
    expect(themes.light.typography.caption).toEqual({
      fontFamily: 'IBM Plex Sans',
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      letterSpacing: 0.48,
      textTransform: 'uppercase',
    });
    expect(themes.light.typography.displayBalance?.letterSpacing).toBe(-0.8);
    expect(themes.light.typography.amount?.fontVariant).toEqual(['tabular-nums']);
  });

  it('keeps sizes as plain numbers', () => {
    expect(themes.light.radius.full).toBe(9999);
    expect(themes.light.space['4']).toBe(16);
  });
});

describe('generateTypeScript', () => {
  it('emits const exports without runtime dependencies', () => {
    const ts = generateTypeScript(source);
    expect(ts).toContain('export const colors = {');
    expect(ts).toContain('export const nativeThemes = {');
    expect(ts).not.toContain('import ');
    expect(ts).not.toContain('"description"');
  });
});
