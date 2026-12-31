// A pretend Windows PC for the install tests: every command, download and file lands here, so no
// test can install anything. The state file goes to a temporary folder.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { checkDeps } from './check-deps.mjs';
import { runnerOn } from './engine/runs.mjs';
import { catalog } from './setup-facts.mjs';

export const HOME = 'C:\\Users\\tester';
export const APPDATA = `${HOME}\\AppData\\Roaming`;
export const LOCAL = `${HOME}\\AppData\\Local`;
export const BIN = `${HOME}\\.local\\bin`;
export const PROGRAMS = 'C:\\Program Files';
export const SECRET = 'do-not-leak-this-value';
export const CLAUDE_CONFIG = `${HOME}\\.claude.json`;
export const SETTINGS = `${APPDATA}\\McNeel\\Rhinoceros\\8.0\\settings\\settings-Scheme__Default.xml`;
export const NOTE = `${HOME}\\.claude\\CLAUDE.md`;
export const WINGET = `${LOCAL}\\Microsoft\\WindowsApps\\winget.exe`;
/** The rhinomcp plugin folder, and a plugin there (SPEC 3.3). */
export const RHINOMCP_ROOT = `${APPDATA}\\McNeel\\Rhinoceros\\packages\\8.0\\rhinomcp`;
export const LAUNCHER = `${LOCAL}\\AccountSwitch\\mcp\\rhinomcp-launch.py`;
/** The arguments of `<client> mcp add rhino … --` that run the launcher. */
export const LAUNCHER_COMMAND = ['uv', 'run', '--no-project', '--quiet', LAUNCHER];

/** The file of Microsoft's C++ runtime that the Python packages need (SPEC 3.3). */
export const RUNTIME = 'C:\\Windows\\System32\\msvcp140.dll';

export const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false });
export const exit = (code, stderr = '') => ({ code, stdout: '', stderr, timedOut: false });
export const notThere = () => ({
  code: null,
  stdout: '',
  stderr: '',
  timedOut: false,
  spawnError: 'ENOENT',
});

/** What the default fake download serves, standing in for a real installer. */
export const PRETEND_INSTALLER = 'installer bytes';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Every install step of the Windows catalog, those that bring the C++ runtime too. */
export const installSteps = catalog.items
  .flatMap((item) => item.install.steps)
  .flatMap((step) => [step, ...(step.runtime ?? [])]);

/** The hash the catalog pins for an installer of this file name. */
export function pinnedHash(fileName) {
  return installSteps.find(
    (step) => step.kind === 'download-installer' && step.url.endsWith(`/${fileName}`),
  )?.sha256;
}

/** The newest releases the pretend publishers announce for the latest installers (SPEC 3.3). */
export const LATEST = { node: '26.13.1', git: '2.56.1', gh: '2.105.0', paseo: '0.17.4' };
export const LATEST_URLS = {
  node: `https://nodejs.org/dist/v${LATEST.node}/node-v${LATEST.node}-x64.msi`,
  git: `https://github.com/git-for-windows/git/releases/download/v${LATEST.git}.windows.1/Git-${LATEST.git}-64-bit.exe`,
  gh: `https://github.com/cli/cli/releases/download/v${LATEST.gh}/gh_${LATEST.gh}_windows_amd64.msi`,
  paseo: `https://github.com/getpaseo/paseo/releases/download/v${LATEST.paseo}/Paseo-Setup-${LATEST.paseo}-x64.exe`,
};
const release = (url) => ({
  tag_name: 'v-latest',
  assets: [
    { name: 'checksums.txt', browser_download_url: 'https://github.com/x/y', digest: null },
    {
      name: url.split('/').pop(),
      browser_download_url: url,
      digest: `sha256:${sha256(PRETEND_INSTALLER)}`,
    },
  ],
});

/**
 * What the pretend publishers answer to the lookups of the latest installers, with the hash of the
 * pretend installer; undefined for any other address.
 */
export function latestAnswer(url) {
  if (url === 'https://nodejs.org/dist/index.json')
    return JSON.stringify([
      { version: 'v27.0.0', lts: false },
      { version: `v${LATEST.node}`, lts: 'Lithium' },
      { version: 'v24.22.3', lts: 'Krypton' },
    ]);
  if (url === `https://nodejs.org/dist/v${LATEST.node}/SHASUMS256.txt`)
    return [
      `${'0'.repeat(64)}  node-v${LATEST.node}-arm64.msi`,
      `${sha256(PRETEND_INSTALLER)}  node-v${LATEST.node}-x64.msi`,
    ].join('\n');
  if (url === 'https://api.github.com/repos/git-for-windows/git/releases/latest')
    return JSON.stringify(release(LATEST_URLS.git));
  if (url === 'https://api.github.com/repos/cli/cli/releases/latest')
    return JSON.stringify(release(LATEST_URLS.gh));
  if (url === 'https://api.github.com/repos/getpaseo/paseo/releases/latest') {
    // The installer that holds every architecture comes first and must not be taken.
    const answer = release(LATEST_URLS.paseo);
    answer.assets.unshift({
      name: `Paseo-Setup-${LATEST.paseo}.exe`,
      browser_download_url: LATEST_URLS.paseo.replace('-x64.exe', '.exe'),
      digest: `sha256:${'0'.repeat(64)}`,
    });
    return JSON.stringify(answer);
  }
  return undefined;
}

/** Files in memory, with the shape of InstallFiles. */
export function memoryFiles(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  return {
    store,
    read: (path) => store.get(path),
    write: (path, data) => store.set(path, Buffer.from(data)),
    copy: (from, to) => store.set(to, store.get(from)),
    copyTree: (from, to) => {
      for (const [file, bytes] of store)
        if (file.startsWith(from + win32.sep)) store.set(to + file.slice(from.length), bytes);
    },
    makeFolder: () => {},
    rename: (from, to) => {
      if (!store.has(from)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      store.set(to, store.get(from));
      store.delete(from);
    },
    remove: (path) => store.delete(path),
    // Folders are not kept here: only files are.
    removeEmptyFolder: () => {},
    // The pretend installer hashes as its pin says, since a test has no real installer. Any other
    // bytes get their real hash, so a test can serve a tampered file.
    hash: async (path) => {
      const bytes = store.get(path);
      if (!bytes) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (bytes.toString() === PRETEND_INSTALLER)
        return pinnedHash(win32.basename(path)) ?? sha256(bytes);
      return sha256(bytes);
    },
    save: async (path, body) => {
      store.set(path, Buffer.from(await new Response(body).arrayBuffer()));
    },
    append: (path, text) =>
      store.set(path, Buffer.concat([store.get(path) ?? Buffer.alloc(0), Buffer.from(text)])),
    tail: (path, max) => (store.get(path) ?? Buffer.alloc(0)).subarray(-max),
  };
}

const VERSION_ANSWERS = {
  git: 'git version 2.50.0',
  node: 'v24.22.1',
  uv: 'uv 0.9.0',
  uvx: 'uvx 0.9.0',
  py: 'Python 3.13.5',
  claude: '2.1.0 (Claude Code)',
  codex: 'codex-cli 0.50.0',
  wrangler: '4.173.1',
  vercel: 'Vercel CLI 69.1.0\n69.1.0',
  blender: 'Blender 5.2.3',
};

const lower = (path) => path.toLowerCase();

/**
 * `on(request, name, pc)` answers a command first; undefined leaves it to the defaults, where an
 * install "succeeds" without changing anything. `pc.add(path)` makes a file appear.
 */
export function fakePc({
  present = [],
  files: initialFiles = {},
  folders = {},
  on = () => undefined,
  fetch,
  policy = { CurrentUser: 'RemoteSigned' },
  userPath = BIN,
  machinePath = 'C:\\Windows\\System32',
  pythonUtf8 = '1',
  blenderInstalls = [],
  zwcadInstalls = [],
  running = [],
  pip = [],
  exclusive,
  now,
  itemTimeoutMs,
  cancelGraceMs,
  // Short, so a test that ends with a command still going does not wait out the real 10 s.
  stopGraceMs = 5,
} = {}) {
  const memory = memoryFiles(initialFiles);
  const paths = new Set(present.map(lower));
  // As written, so a listing gives names a test can find again.
  const named = new Map(present.map((path) => [lower(path), path]));
  // A file moved into place or removed is there or gone for the checks too.
  const files = {
    ...memory,
    // A file written is there for the checks too, as on a real disk.
    write: (path, data) => {
      memory.write(path, data);
      pc.add(path);
    },
    rename: (from, to) => {
      memory.rename(from, to);
      pc.drop(from);
      pc.add(to);
    },
    remove: (path) => {
      memory.remove(path);
      pc.drop(path);
    },
  };
  const pc = {
    calls: [],
    downloads: [],
    files,
    running: new Set(running),
    pip: new Set(pip),
    /** The user PATH as the registry holds it, unexpanded. */
    rawUserPath: userPath,
    pathWrites: [],
    broadcasts: 0,
    snapshotFails: false,
    policy,
    pythonUtf8,
    versions: { ...VERSION_ANSWERS },
    lockHolders: 0,
    insideLock: [],
    add: (path) => {
      paths.add(lower(path));
      named.set(lower(path), path);
    },
    drop: (path) => {
      paths.delete(lower(path));
      named.delete(lower(path));
    },
    has: (path) => paths.has(lower(path)),
    log() {
      const text = [...files.store.entries()].filter(([path]) => path.includes('setup-'));
      return text.map(([, bytes]) => bytes.toString('utf8')).join('');
    },
    /** Commands that are not checks: what a run would really have changed. */
    named: (name) => pc.calls.filter((call) => commandName(call) === name),
  };
  const env = {
    PATH: 'C:\\stale',
    USERPROFILE: HOME,
    APPDATA,
    LOCALAPPDATA: LOCAL,
    ProgramFiles: PROGRAMS,
    SystemRoot: 'C:\\Windows',
    CLAUDE_CONFIG_DIR: 'C:\\some\\account',
    ANTHROPIC_API_KEY: SECRET,
    OPENAI_API_KEY: SECRET,
    CLAUDECODE: '1',
  };
  pc.env = env;

  const run = async (request) => {
    pc.calls.push(request);
    if (pc.lockHolders > 0) pc.insideLock.push(request);
    const name = commandName(request);
    const script = name === 'powershell' ? request.args.at(-1) : '';
    if (script.includes('GetFolderPath')) {
      if (pc.snapshotFails) return exit(1);
      return ok(
        JSON.stringify({
          machinePath,
          userPath: pc.rawUserPath.replaceAll('%USERPROFILE%', HOME),
          pythonUtf8: pc.pythonUtf8,
          documents: `${HOME}\\Documents`,
          executionPolicy: pc.policy,
          blenderInstalls,
          zwcadInstalls,
        }),
      );
    }
    const custom = await on(request, name, pc);
    if (custom) return custom;
    if (script.includes('OpenSubKey'))
      return ok(JSON.stringify({ value: pc.rawUserPath === null ? null : pc.rawUserPath }));
    if (script.includes("SetValue('Path'")) {
      pc.pathWrites.push(request.env.ACCOUNTSWITCH_VALUE);
      pc.rawUserPath = request.env.ACCOUNTSWITCH_VALUE;
      return ok();
    }
    if (script.includes('SendMessageTimeout')) {
      pc.broadcasts++;
      return ok();
    }
    if (script.includes('SetEnvironmentVariable')) {
      if (request.env.ACCOUNTSWITCH_NAME === 'PYTHONUTF8')
        pc.pythonUtf8 = request.env.ACCOUNTSWITCH_VALUE;
      return ok();
    }
    if (script.includes('Set-ExecutionPolicy')) {
      pc.policy = { ...pc.policy, CurrentUser: request.env.ACCOUNTSWITCH_VALUE };
      return ok();
    }
    if (name === 'tasklist') {
      const image = /IMAGENAME eq (.+)$/.exec(request.args[1])[1];
      return ok(
        pc.running.has(image)
          ? `"${image}","4321","Console","1","1,024 K"\r\n`
          : 'INFO: No tasks are running which match the specified criteria.\r\n',
      );
    }
    if (request.args.includes('show') && request.args.includes('pip')) {
      const names = request.args.slice(request.args.indexOf('show') + 1);
      return ok(
        names
          .filter((package_) => pc.pip.has(package_))
          .map((package_) => `Name: ${package_}\nVersion: 1\n`)
          .join('---\n'),
      );
    }
    if (['--version', '-v'].includes(request.args.at(-1)) && pc.versions[name])
      return ok(pc.versions[name]);
    return ok();
  };

  const check = checkDeps({
    platform: 'win32',
    env,
    home: HOME,
    run,
    exists: (path) => paths.has(lower(path)),
    listFolders: (path) => folders[path] ?? [],
    listFiles: (path) =>
      [...named.values()]
        .filter((file) => lower(win32.dirname(file)) === lower(path))
        .map((file) => win32.basename(file)),
    // As the real one: a check takes a file it cannot read for one that is not there.
    readFile: (path) => {
      try {
        return files.read(path);
      } catch {
        return undefined;
      }
    },
    readFileLater: async (path) => {
      try {
        return files.read(path);
      } catch {
        return undefined;
      }
    },
    executable: (provider) => {
      const file = provider === 'claude-cli' ? `${BIN}\\claude.exe` : `${APPDATA}\\npm\\codex.cmd`;
      return paths.has(lower(file)) ? file : undefined;
    },
    exclusive:
      exclusive ??
      (async (task) => {
        pc.lockHolders++;
        try {
          return await task();
        } finally {
          pc.lockHolders--;
        }
      }),
  });
  pc.check = check;
  pc.overrides = {
    fetch:
      fetch ??
      (async (url) => {
        pc.downloads.push(url);
        return new Response(latestAnswer(url) ?? PRETEND_INSTALLER);
      }),
    files,
    ...(now ? { now } : {}),
    ...(itemTimeoutMs ? { itemTimeoutMs } : {}),
    ...(cancelGraceMs ? { cancelGraceMs } : {}),
    stopGraceMs,
  };
  return pc;
}

/** Every change of `path` that comes from the setup itself; a pretend program writes into `store`. */
export function changesOf(pc, path) {
  const changes = [];
  for (const name of ['write', 'copy', 'copyTree', 'rename', 'remove', 'save', 'append']) {
    const change = pc.files[name];
    pc.files[name] = (...args) => {
      if (args.slice(0, 2).includes(path)) changes.push(name);
      return change(...args);
    };
  }
  return changes;
}

export function commandName(request) {
  return win32
    .basename(request.program)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, '');
}

/** A hang in a run fails its test instead of the whole suite. */
function inTime(promise, ms = 20000) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('still not finished')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A runner on a pretend PC, with its state file in a temporary folder. */
export async function withRunner(options, body) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-setup-runner-'));
  const pc = fakePc(options);
  const runner = await runnerOn(pc, directory);
  try {
    await inTime(body({ runner, pc, directory }));
  } finally {
    await inTime(runner.close());
    await rm(directory, { recursive: true, force: true });
  }
}

export const stateFile = (directory) => join(directory, 'setup-state.json');
/** What is in there, or undefined without one. */
export const stateIn = (directory) =>
  existsSync(stateFile(directory)) ? JSON.parse(readFileSync(stateFile(directory))) : undefined;

export const statusOf = (run, id) => run.items.find((item) => item.id === id)?.status;
export const itemOf = (run, id) => run.items.find((item) => item.id === id);

/** Poll until the condition holds, without assuming how many turns a fake takes. */
export async function until(condition, what = 'condition') {
  const limit = Date.now() + 10000;
  while (Date.now() < limit) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`never happened: ${what}`);
}
