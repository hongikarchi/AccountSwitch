// The Node engine and the Rust one on the same invented files: asked the same, they must
// answer the same and leave the same files, byte for byte. For what the engine writes into the
// folders of Claude Code and Codex CLI, and for its own data, which either engine must be able to read.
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
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { openPage, startEngine } from './start-engine.mjs';

/**
 * Runs both engines one after the other, each on what `prepare({ directory, home })` puts into an
 * empty data folder and an empty home; the paths are the same for both. `work({ ask, app, by,
 * directory, home })` asks as the page does (`ask` of openPage), and what it returns is compared
 * too. Then the engine is ended, if `work` did not do that already, and every file is looked at.
 *
 * `options({ directory, home })` is what startEngine gets besides: stand-ins, environment. `alike(text,
 * name)` gives a file's text without what cannot be the same twice, such as a time; `name` is its
 * path with `/` in it, of which `named(name)` does the same. Of `launch.json` only its being there
 * counts, and `signed-out.json` is only the Rust engine's (SPEC 2.7).
 */
export async function compareEngines({
  prepare = () => {},
  options = () => ({}),
  work,
  alike = (text) => text,
  named = (name) => name,
}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-both-')));
  const place = { directory: join(root, 'data'), home: join(root, 'home') };
  const clean = () => {
    for (const name of readdirSync(root))
      rmSync(join(root, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  const run = async (by) => {
    clean();
    for (const folder of Object.values(place)) mkdirSync(folder);
    await prepare(place);
    const before = filesOf(root, alike, named);
    const app = await startEngine({ ...place, ...options(place), by });
    try {
      const answers = await work({ ...place, ask: await openPage(app), app, by });
      await app.close();
      return { before, answers, after: filesOf(root, alike, named) };
    } finally {
      await app.close();
    }
  };
  try {
    const today = await run('node');
    const coming = await run('rust');
    assert.deepEqual(coming.before, today.before, '`prepare` made something else the second time');
    assert.deepEqual(coming.answers, today.answers, 'the engines answered differently');
    assert.deepEqual(coming.after, today.after, 'the engines left different files');
  } finally {
    clean();
    rmSync(root, { recursive: true });
  }
}

/** Every folder, link and file below `root` by its path, with what is in it and who may read it. */
function filesOf(root, alike, named) {
  const found = {};
  const look = (folder) => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      const name = named(relative(root, path).replaceAll('\\', '/'));
      if (name === 'data/signed-out.json') continue;
      assert.equal(name in found, false, `two files are called ${name}`);
      const stat = lstatSync(path);
      // Windows has no such bits; its permissions are the subject of folder-access.test.mjs.
      const mode = process.platform === 'win32' ? '' : (stat.mode & 0o777).toString(8) + ' ';
      if (stat.isSymbolicLink()) found[name] = `link to ${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        found[name] = `${mode}folder`;
        look(path);
      } else if (name === 'data/launch.json') found[name] = `${mode}file`;
      else {
        const bytes = readFileSync(path);
        const text = bytes.toString('utf8');
        const isText = Buffer.from(text).equals(bytes);
        found[name] = `${mode}file: ` + (isText ? alike(text, name) : bytes.toString('hex'));
      }
    }
  };
  look(root);
  return found;
}
