import { readFileSync } from 'node:fs';
import { getAsset, isSea } from 'node:sea';

// The facts of the setup, from `setup-manifest/`, whose README says how its files are written. The Rust
// engine reads the same files (`src/engine/build.rs`, ADR-063). From source they are read from that
// folder; in the packaged engine from its SEA assets (scripts/build-exe.mjs).

const text = (name: string) =>
  isSea()
    ? getAsset(`setup-manifest/${name}`, 'utf8')
    : readFileSync(new URL(`../../setup-manifest/${name}`, import.meta.url), 'utf8');

/** JSON with whole lines of comments. */
const file = (name: string) => JSON.parse(text(`${name}.jsonc`).replace(/^\s*\/\/.*$/gm, ''));

/** Without its lines of comments. PowerShell takes a script as one line of its command. */
function script(name: string) {
  const lines = text(name)
    .trimEnd()
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line));
  return name.endsWith('.ps1') ? lines.map((line) => line.trim()).join('') : lines.join('\n');
}

/** `git.user`: a value within a value. `scripts/x.ps1`: the text of a file. */
function named(name: string): unknown {
  if (name.includes('/')) return script(name);
  const found = name.split('.').reduce((of, key) => of?.[key], values);
  if (found === undefined) throw new Error(`setup-manifest has no value ${name}`);
  return found;
}

/**
 * With the values in the place of their names. A text that is only a name becomes the value, and in a
 * list the entries of a value that is one.
 */
function filled(value: unknown): any {
  if (typeof value === 'string') {
    const only = /^\{([^{}]+)\}$/.exec(value);
    return only ? named(only[1]) : value.replace(/\{([^}]*)\}/g, (_, name) => String(named(name)));
  }
  if (Array.isArray(value))
    return value.flatMap((entry) => (typeof entry === 'string' ? filled(entry) : [filled(entry)]));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, filled(entry)]));
}

/** Everything the other files take by name. One by one: a value may take those above it. */
export const values: any = { pins: file('pins') };
for (const [name, value] of Object.entries(file('values'))) values[name] = filled(value);

export const catalogFile = filled(file('catalog'));
export const checkFacts = filled(file('check'));
export const installFacts = filled(file('install'));
export const switchFacts = filled(file('switches'));
