// The engine on invented files, compared with what was recorded in tests/recorded/: asked the
// same, it must answer the same and leave the same files, byte for byte. For what the engine writes into
// the folders of Claude Code and Codex CLI, and for its own data, which an earlier or a later version
// must be able to read. `node --test --test-update-snapshots <file>` records anew (docs/PLAN.md section 2).
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { snapshot } from 'node:test';
import { openPage, startEngine } from './start-engine.mjs';

snapshot.setResolveSnapshotPath((file) =>
  join(file, '../recorded', basename(file, '.test.mjs') + '.snapshot'),
);

/**
 * Runs the engine on what `prepare({ directory, home })` puts into an empty data folder and an empty
 * home. `work({ ask, app, directory, home })` asks as the page does (`ask` of openPage), and what it
 * returns is compared. Then the engine is ended, if `work` did not do that already, and every file
 * that is new, changed or gone is compared too. The record of the test `t` is the same on every
 * system.
 *
 * `options({ directory, home })` is what startEngine gets besides: stand-ins, environment. `alike(text,
 * name)` gives a file's text without what cannot be the same twice, such as a time; `name` is its
 * path with `/` in it, of which `named(name)` does the same. Of `launch.json` only its being there
 * counts, and `signed-out.json` is left out: it is made beside the start (SPEC 2.7).
 */
export async function compareRecorded(t, options) {
  if (process.platform === 'linux') return t.skip('the app is for Windows and macOS');
  t.assert.snapshot(await recordOf(options), { serializers: [String] });
}

/** What would be recorded. */
export async function recordOf({
  prepare = () => {},
  options = () => ({}),
  work,
  alike = (text) => text,
  named = (name) => name,
}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-recorded-')));
  const place = { directory: join(root, 'data'), home: join(root, 'home') };
  let app;
  try {
    for (const folder of Object.values(place)) mkdirSync(folder);
    await prepare(place);
    const before = filesOf(root, alike, named);
    app = await startEngine({ ...place, ...options(place) });
    const answers = await work({ ...place, ask: await openPage(app), app });
    await app.close();
    return anywhere(lines({ answers, files: changes(before, filesOf(root, alike, named)) }), root);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** The text of a file, or a character for each byte when that is no text. */
export function readable(bytes) {
  const text = bytes.toString();
  return Buffer.from(text).equals(bytes) ? text : bytes.toString('latin1');
}

/**
 * Every folder, link and file below `root` by its path. Who may read what the engine writes is
 * tested in src/engine/src/whole_file.rs and folder-access.test.mjs.
 */
function filesOf(root, alike, named) {
  const found = {};
  const look = (folder) => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      const name = named(relative(root, path).replaceAll('\\', '/'));
      if (name === 'data/signed-out.json') continue;
      assert.equal(name in found, false, `two files are called ${name}`);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) found[name] = `link to ${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        found[name] = 'folder';
        look(path);
      } else if (name === 'data/launch.json') found[name] = 'file';
      else found[name] = 'file: ' + alike(readable(readFileSync(path)), name);
    }
  };
  look(root);
  return found;
}

/** What is new or changed, and null for what is gone. */
const changes = (before, after) =>
  Object.fromEntries(
    Object.keys({ ...before, ...after })
      .sort()
      .filter((name) => before[name] !== after[name])
      .map((name) => [name, after[name] ?? null]),
  );

/** One line for each answer and each file. In which order an answer names its parts does not count. */
const lines = (parts) =>
  Object.entries(parts)
    .map(([part, value]) => {
      const entries = Object.entries(value ?? {}).map(
        ([of, it]) => `${of}: ${JSON.stringify(it, byName)}`,
      );
      return [`# ${part}`, ...entries].join('\n');
    })
    .join('\n\n');

const byName = (_, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([one], [other]) => (one < other ? -1 : 1)))
    : value;

/** Without the folder of this run, however often its text was quoted, and with `/` in the paths below it. */
function anywhere(text, root) {
  for (const slash of ['/', '\\', '\\\\', '\\'.repeat(4), '\\'.repeat(8)]) {
    const [here, between] = [root.replaceAll('\\', () => slash), slash].map(RegExp.escape);
    text = text.replace(
      new RegExp(`${here}((?:${between}[^\\\\/"'\\s]*)*)`, 'g'),
      (_, below) => `ROOT${below.replaceAll(slash, '/')}`,
    );
  }
  // The records are public.
  const plain = text.replace(/\\+/g, '/').toLowerCase();
  for (const own of [homedir(), tmpdir()])
    assert.ok(
      !plain.includes(own.replaceAll('\\', '/').toLowerCase()),
      'a folder of this computer',
    );
  return text;
}
