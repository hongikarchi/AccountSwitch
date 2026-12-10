import { expect, test } from 'vitest';
import { tokens } from './tokens';
import css from './tokens.css?raw';

// `color.text` in TypeScript is `--color-text` in CSS; `fontSize: 16` is `font-size: 16px`.
function leaves(node: unknown, path: string[] = []): [string, string][] {
  if (typeof node !== 'object' || node === null) return [[`--${path.join('-')}`, String(node)]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, [...path, key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)]),
  );
}

test('tokens.ts and tokens.css hold the same values', () => {
  const declared = new Map<string, string>();
  for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))
    declared.set(match[1] ?? '', (match[2] ?? '').trim());

  for (const [name, value] of leaves(tokens)) {
    const inCss = declared.get(name);
    expect(inCss, name).toBeDefined();
    expect(inCss?.replace(/^"(.*)"$/, '$1').replace(/px$/, ''), name).toBe(value);
  }
});
