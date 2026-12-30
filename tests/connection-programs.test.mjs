// Where the engine finds gh, git, wrangler and vercel (SPEC 8.6, 8.7), with stand-ins in those places of
// a scratch home and of PATH, never the real programs of this computer. On a Mac the places of Homebrew
// and of Apple's developer tools are real, so the way to them and to git is not tried there.
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineTests, written } from './helpers/engine/start-engine.mjs';
import { signedInServer } from './helpers/signed-in-server.mjs';

const { test } = engineTests();
const helper = (name) => new URL(`./helpers/${name}.mjs`, import.meta.url);
const windows = process.platform === 'win32';
const SCRIPTS = { wrangler: 'wrangler/bin/wrangler.js', vercel: 'vercel/dist/vc.js' };

/** Asks for the three states and answers with what ran: the program and, of npm's, its script. */
async function ran(home, env) {
  const log = join(home, 'seen.log');
  rmSync(log, { force: true });
  const app = await signedInServer({
    home,
    env: { FAKE_GH_DIR: home, FAKE_DEPLOY_DIR: home, ...env },
    programs: {
      gh: 'installed',
      wrangler: 'installed',
      vercel: 'installed',
      // On a Mac the real one of Homebrew would come first.
      git: windows ? 'installed' : fileURLToPath(helper('fake-git')),
    },
  });
  try {
    for (const service of ['github', 'cloudflare', 'vercel']) await app.call('/' + service);
  } finally {
    await app.close();
  }
  const seen = {};
  const from = (path) => relative(home, path).replaceAll('\\', '/');
  for (const { name, by, script } of written(log)) seen[name] = { by: from(by), script };
  for (const it of Object.values(seen)) if (it.script) it.script = from(it.script);
  return seen;
}

async function inHome(work) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-home-')));
  try {
    writeFileSync(join(home, 'state.json'), JSON.stringify({ login: 'octo-cat' }));
    await work(home);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** A script in the place where npm puts the one of this program. */
function npmScript(folder, name) {
  const file = join(folder, 'node_modules', SCRIPTS[name]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `import(${JSON.stringify(helper('fake-' + name).href)});\n`);
  return file;
}

test(
  'on Windows the places of the installers come first, then PATH',
  { skip: !windows && 'the places are those of Windows' },
  () =>
    inHome(async (home) => {
      // Node under the names of the others, one file with many names.
      const node = join(home, 'node-itself.exe');
      copyFileSync(process.execPath, node);
      const put = (path) => {
        mkdirSync(dirname(join(home, path)), { recursive: true });
        linkSync(node, join(home, path));
      };
      const places = {
        gh: ['Program Files/GitHub CLI', 'AppData/Local/Programs/GitHub CLI', 'on-path'],
        git: ['Program Files/Git/cmd', 'AppData/Local/Programs/Git/cmd', 'on-path'],
        node: ['npm-on-path', 'Program Files/nodejs', 'on-path'],
      };
      for (const [name, folders] of Object.entries(places))
        for (const folder of folders) put(`${folder}/${name}.exe`);
      for (const folder of ['AppData/Roaming/npm', 'npm-on-path'])
        for (const name of Object.keys(SCRIPTS)) {
          npmScript(join(home, folder), name);
          writeFileSync(join(home, folder, `${name}.cmd`), '');
        }
      const env = {
        PATH: ['no-such-folder', '', 'npm-on-path', 'on-path']
          .map((folder) => folder && join(home, folder))
          .concat(process.env.SystemRoot + '\\System32')
          .join(';'),
        NODE_OPTIONS: `--import=${helper('fake-by-name').href}`,
      };
      const npm = (folder, by) =>
        Object.fromEntries(
          Object.entries(SCRIPTS).map(([name, script]) => [
            name,
            { by, script: `${folder}/node_modules/${script}` },
          ]),
        );
      const native = (at) => ({
        gh: { by: `${places.gh[at]}/gh.exe`, script: undefined },
        git: { by: `${places.git[at]}/git.exe`, script: undefined },
      });
      // Windows holds a program for a moment after it ended; only `recursive` tries again.
      const again = { recursive: true, maxRetries: 10, retryDelay: 200 };
      const gone = (...paths) => paths.forEach((path) => rmSync(join(home, path), again));

      assert.deepEqual(await ran(home, env), {
        ...native(0),
        ...npm('AppData/Roaming/npm', 'Program Files/nodejs/node.exe'),
      });

      // A `.cmd` without its script is passed over, and Node beside the next one is taken.
      gone(`${places.gh[0]}/gh.exe`, `${places.git[0]}/git.exe`);
      for (const script of Object.values(SCRIPTS))
        gone(`AppData/Roaming/npm/node_modules/${script}`);
      assert.deepEqual(await ran(home, env), {
        ...native(1),
        ...npm('npm-on-path', 'npm-on-path/node.exe'),
      });

      gone(`${places.gh[1]}/gh.exe`, `${places.git[1]}/git.exe`);
      gone('npm-on-path/node.exe', 'Program Files/nodejs/node.exe');
      assert.deepEqual(await ran(home, env), {
        ...native(2),
        ...npm('npm-on-path', 'on-path/node.exe'),
      });

      gone('on-path/gh.exe', 'on-path/git.exe', 'on-path/node.exe');
      assert.deepEqual(await ran(home, env), {});
    }),
);

test(
  "on a Mac the user's own folder comes first, and npm's script is behind the link",
  { skip: windows && 'the places are not those of Windows' },
  () =>
    inHome(async (home) => {
      const own = join(home, '.local', 'bin');
      const node = join(home, '.local', 'node', 'bin', 'node');
      const onPath = join(home, 'on-path');
      for (const folder of [own, dirname(node), onPath]) mkdirSync(folder, { recursive: true });
      const script = (file, line) => {
        writeFileSync(file, `#!/bin/sh\n${line} "$@"\n`);
        chmodSync(file, 0o755);
      };
      // Each says which one it is: behind the script it is always the same Node.
      const run = (file) => `FAKE_BY="${file}" exec "${process.execPath}"`;
      for (const gh of [join(own, 'gh'), join(onPath, 'gh')])
        script(gh, `${run(gh)} "${fileURLToPath(helper('fake-gh'))}"`);
      for (const it of [node, join(onPath, 'node')]) script(it, run(it));
      for (const name of Object.keys(SCRIPTS))
        symlinkSync(npmScript(join(home, '.local', 'lib'), name), join(own, name));

      const { git: _, ...seen } = await ran(home, { PATH: `${onPath}:/usr/bin:/bin` });
      assert.deepEqual(seen, {
        gh: { by: '.local/bin/gh', script: undefined },
        wrangler: {
          by: '.local/node/bin/node',
          script: '.local/lib/node_modules/wrangler/bin/wrangler.js',
        },
        vercel: {
          by: '.local/node/bin/node',
          script: '.local/lib/node_modules/vercel/dist/vc.js',
        },
      });
    }),
);
