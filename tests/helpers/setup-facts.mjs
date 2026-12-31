// The facts of the setup for the tests: `setup-manifest/`, whose README says how its files are written.
// Read here once more, so that a test asks no engine what is right; that an engine has the same
// catalog is asked in server.test.mjs.
import { readFileSync } from 'node:fs';

const FOLDER = new URL('../../setup-manifest/', import.meta.url);
const linesOf = (name, comment) =>
  readFileSync(new URL(name, FOLDER), 'utf8')
    .trimEnd()
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(comment));
const read = (name) => JSON.parse(linesOf(`${name}.jsonc`, '//').join('\n'));

function named(name) {
  if (name.startsWith('scripts/')) {
    const lines = linesOf(name, '#');
    return name.endsWith('.ps1') ? lines.map((line) => line.trim()).join('') : lines.join('\n');
  }
  const value = name.split('.').reduce((of, key) => of?.[key], values);
  if (value === undefined) throw new Error(`setup-manifest has no value ${name}`);
  return value;
}

/** With the values in the place of their names in braces. */
function filled(value) {
  if (typeof value === 'string') {
    const [, only] = /^\{([^{}]+)\}$/.exec(value) ?? [];
    return only ? named(only) : value.replace(/\{([^}]*)\}/g, (_, name) => named(name));
  }
  if (Array.isArray(value))
    return value.flatMap((entry) => (typeof entry === 'string' ? filled(entry) : [filled(entry)]));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, filled(entry)]));
}

export const values = { pins: read('pins') };
// One by one: a value may take those above it.
for (const [name, value] of Object.entries(read('values'))) values[name] = filled(value);
export const PINS = values.pins;
export const checkFacts = filled(read('check'));
export const installFacts = filled(read('install'));
export const switchFacts = filled(read('switches'));

/** The handlers of a switch by their events, as Claude Code's settings.json has them. */
export function hooksOf({ hooks }, script) {
  const events = {};
  for (const { event, group, handler } of hooks) {
    const run = { type: 'command', command: 'node', args: [script], ...handler };
    (events[event] ??= []).push({ ...group, hooks: [run] });
  }
  return events;
}

const { groups, items: written } = filled(read('catalog'));
const own = {
  win32: written.map(({ mac: _, ...item }) => item),
  // Of an item with `mac`, only the update steps in there are for a Mac.
  darwin: written.flatMap(({ mac, update: _, ...shared }) => {
    if (mac) return [{ ...shared, ...mac, platforms: ['win32', 'darwin'] }];
    return shared.platforms?.includes('darwin') ? [shared] : [];
  }),
};

/** The items of a system, and the groups that hold them. */
export const catalogFor = (platform) => ({
  groups: groups.filter(({ id }) => own[platform]?.some((item) => item.group === id)),
  items: own[platform] ?? [],
});
export const catalog = catalogFor('win32');
