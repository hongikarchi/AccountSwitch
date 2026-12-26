// A skill is installed as a folder of its own and cannot share a file with another, so a few parts
// are copied from one skill to another on purpose (ADR-043). A change to one copy belongs in both.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const skills = join(import.meta.dirname, '..', 'setup-content', 'claude', 'skills');

/** The scripts of one skill as one text: a part may move to another file of its skill. */
const scripts = (pattern) =>
  globSync(pattern, { cwd: skills })
    .map((file) => readFileSync(join(skills, file), 'utf8').replaceAll('\r\n', '\n'))
    .join('\n');

/**
 * Python as it runs: without the docstrings, comment lines and types that only one copy has, and
 * with the one statement that the two copies write differently in one form.
 */
const running = (text) =>
  text
    .replace(/^ *"""[\s\S]*?"""\n/gm, '')
    .replace(/^ *#.*\n/gm, '')
    .replace(/^def .*:$/gm, (line) =>
      line
        .replace(/ -> .*:$/, ':')
        .replace(/: \w+/g, '')
        .replaceAll(' = ', '='),
    )
    .replace('out = []\n    pos = 0\n    fixed = 0\n', 'out, pos, fixed = [], 0, 0\n');

const COPIES = [
  {
    // Finding the running app, and being sure that it is the app.
    copies: ['account-switch/scripts/*.mjs', 'secret-store/scripts/*.mjs'],
    parts: [
      ['function dataFolder() {', '\n}\n'],
      ['// Exactly what the app writes', 'file.pid < 1)'],
      ['async function listening(', '\n}\n'],
      ['// An agent of its own uses no proxy', 'done(new '],
    ],
  },
  {
    // A drawing's thin lines and its size in SVG.
    copies: ['dwg-to-figma/scripts/*.py', 'link-to-figma/scripts/*.py'],
    parts: [['_TAG = re.compile(', 'def make_svg(']],
    as: running,
  },
];

test('code copied between two skills is the same in both', () => {
  for (const { copies, parts, as = (text) => text } of COPIES) {
    const texts = copies.map(scripts);
    for (const [from, to] of parts) {
      const [one, other] = texts.map((text, at) => {
        const [, part, again] = text.split(from);
        const end = part?.indexOf(to) ?? -1;
        assert.ok(end >= 0, `${copies[at]} has no part from "${from}" to "${to}"`);
        assert.equal(again, undefined, `${copies[at]} has the part from "${from}" twice`);
        return as(from + part.slice(0, end));
      });
      assert.ok(one === other, `${copies.join(' and ')} differ in the part from "${from}"`);
    }
  }
});
