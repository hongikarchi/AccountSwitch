// A pretend Mac for the install tests (SPEC 3.12): every command, download and file lands here, so
// no test can install anything. The state file goes to a temporary folder.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { realCheckDeps } from '../../src/core/setup/check-deps.ts';
import { FIND_PACKAGES } from '../../src/core/setup/checks.ts';
import { buildInstallDeps } from '../../src/core/setup/install-deps.ts';
import { SetupRunner } from '../../src/core/setup/runner.ts';

export const HOME = '/Users/tester';
export const BIN = `${HOME}/.local/bin`;
export const NODE = `${HOME}/.local/node`;
export const ZSHRC = `${HOME}/.zshrc`;
export const APPS = `${HOME}/Applications`;
export const TOOLS = '/Library/Developer/CommandLineTools';
export const PASEO_SETTINGS = `${HOME}/Library/Application Support/Paseo/desktop-settings.json`;
export const SECRET = 'do-not-leak-this-value';
export const START_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

export const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false });
export const exit = (code, stderr = '') => ({ code, stdout: '', stderr, timedOut: false });

export const PRETEND_DOWNLOAD = 'archive bytes';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const LATEST = { node: '26.15.0', gh: '2.106.1', paseo: '0.20.3' };
export const LATEST_URLS = {
  node: `https://nodejs.org/dist/v${LATEST.node}/node-v${LATEST.node}-darwin-arm64.tar.gz`,
  gh: `https://github.com/cli/cli/releases/download/v${LATEST.gh}/gh_${LATEST.gh}_macOS_arm64.zip`,
  paseo: `https://github.com/getpaseo/paseo/releases/download/v${LATEST.paseo}/Paseo-${LATEST.paseo}-arm64.dmg`,
};
const asset = (url, digest = `sha256:${sha256(PRETEND_DOWNLOAD)}`) => ({
  name: url.split('/').pop(),
  browser_download_url: url,
  digest,
});

/** What the pretend publishers answer to the lookups; undefined for any other address. */
export function latestAnswer(url) {
  if (url === 'https://nodejs.org/dist/index.json')
    return JSON.stringify([
      { version: 'v27.0.0', lts: false },
      { version: `v${LATEST.node}`, lts: 'Lithium' },
    ]);
  if (url === `https://nodejs.org/dist/v${LATEST.node}/SHASUMS256.txt`)
    return [
      `${'0'.repeat(64)}  node-v${LATEST.node}-darwin-x64.tar.gz`,
      `${'1'.repeat(64)}  node-v${LATEST.node}-x64.msi`,
      `${sha256(PRETEND_DOWNLOAD)}  node-v${LATEST.node}-darwin-arm64.tar.gz`,
    ].join('\n');
  if (url === 'https://api.github.com/repos/cli/cli/releases/latest')
    return JSON.stringify({
      assets: [
        // Other platforms and the administrator-only package come first and must not be taken.
        asset(LATEST_URLS.gh.replace('arm64.zip', 'amd64.zip'), `sha256:${'0'.repeat(64)}`),
        asset(LATEST_URLS.gh.replace('arm64.zip', 'universal.pkg'), `sha256:${'0'.repeat(64)}`),
        asset(LATEST_URLS.gh.replace('macOS_arm64.zip', 'windows_amd64.msi')),
        asset(LATEST_URLS.gh),
      ],
    });
  if (url === 'https://api.github.com/repos/getpaseo/paseo/releases/latest')
    return JSON.stringify({
      assets: [
        asset(LATEST_URLS.paseo.replace('arm64.dmg', 'x64.dmg'), `sha256:${'0'.repeat(64)}`),
        asset(LATEST_URLS.paseo.replace('.dmg', '.zip'), `sha256:${'0'.repeat(64)}`),
        asset(LATEST_URLS.paseo),
      ],
    });
  return undefined;
}

const VERSION_ANSWERS = {
  git: 'git version 2.50.1 (Apple Git-155)',
  gh: 'gh version 2.106.1 (2026-12-01)',
  node: 'v26.15.0',
  uv: 'uv 0.13.13',
  uvx: 'uvx 0.13.13',
  'python3.13': 'Python 3.13.9',
  claude: '2.1.0 (Claude Code)',
  codex: 'codex-cli 0.50.0',
};

export const commandName = (request) => posix.basename(request.program);

/**
 * `on(request, name, mac)` answers a command first; undefined leaves it to the defaults, where an
 * install "succeeds" without changing anything. `mac.add(path)` makes a file appear.
 */
export function fakeMac({
  present = [],
  files: initialFiles = {},
  on = () => undefined,
  fetch,
  running = [],
  packages = [],
  startPath = START_PATH,
  shell = '/bin/zsh',
  developerTools = true,
  stopGraceMs = 5,
} = {}) {
  const store = new Map(Object.entries(initialFiles).map(([k, v]) => [k, Buffer.from(v)]));
  const paths = new Set(present);
  if (developerTools) paths.add(`${TOOLS}/usr/bin/git`);
  const under = (path, folder) => path === folder || path.startsWith(`${folder}/`);
  const exists = (path) =>
    store.has(path) || [...paths, ...store.keys()].some((entry) => under(entry, path));
  const move = (from, to) => {
    let moved = false;
    for (const path of [...paths])
      if (under(path, from)) {
        paths.delete(path);
        paths.add(to + path.slice(from.length));
        moved = true;
      }
    for (const [path, bytes] of [...store])
      if (under(path, from)) {
        store.delete(path);
        store.set(to + path.slice(from.length), bytes);
        moved = true;
      }
    if (!moved) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  };
  const files = {
    store,
    read: (path) => store.get(path),
    write: (path, data) => store.set(path, Buffer.from(data)),
    copy: (from, to) => {
      if (store.has(from)) store.set(to, store.get(from));
      else if (paths.has(from)) paths.add(to);
      else throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    makeFolder: (path) => paths.add(path),
    rename: move,
    removeEmptyFolder: () => {},
    remove: (path) => {
      for (const entry of [...paths]) if (under(entry, path)) paths.delete(entry);
      for (const entry of [...store.keys()]) if (under(entry, path)) store.delete(entry);
    },
    hash: async (path) => {
      const bytes = store.get(path);
      if (!bytes) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return sha256(bytes);
    },
    save: async (path, body) => {
      store.set(path, Buffer.from(await new Response(body).arrayBuffer()));
    },
    append: (path, text) =>
      store.set(path, Buffer.concat([store.get(path) ?? Buffer.alloc(0), Buffer.from(text)])),
    tail: (path, max) => (store.get(path) ?? Buffer.alloc(0)).subarray(-max),
  };
  const mac = {
    calls: [],
    downloads: [],
    files,
    running: new Set(running),
    packages: new Set(packages),
    versions: { ...VERSION_ANSWERS },
    lockHolders: 0,
    insideLock: [],
    add: (path) => paths.add(path),
    drop: (path) => files.remove(path),
    has: exists,
    text: (path) => store.get(path)?.toString('utf8'),
    log() {
      const text = [...store.entries()].filter(([path]) => /setup-\d/.test(path));
      return text.map(([, bytes]) => bytes.toString('utf8')).join('');
    },
    named: (name) => mac.calls.filter((call) => commandName(call) === name),
  };
  const env = {
    PATH: startPath,
    HOME,
    SHELL: shell,
    CLAUDE_CONFIG_DIR: '/some/account',
    ANTHROPIC_API_KEY: SECRET,
    OPENAI_API_KEY: SECRET,
    CLAUDECODE: '1',
  };
  mac.env = env;

  const run = async (request) => {
    mac.calls.push(request);
    if (mac.lockHolders > 0) mac.insideLock.push(request);
    const name = commandName(request);
    const custom = await on(request, name, mac);
    if (custom) return custom;
    if (name === 'xcode-select' && request.args[0] === '-p')
      return developerTools ? ok(`${TOOLS}\n`) : exit(2, 'error: unable to get active developer');
    if (name === 'pgrep') return mac.running.has(request.args.at(-1)) ? ok('4321\n') : exit(1);
    if (request.args[0] === '-c' && request.args[1] === FIND_PACKAGES)
      return ok(
        request.args
          .slice(2)
          .filter((package_) => mac.packages.has(package_))
          .map((package_) => `Name: ${package_}\n`)
          .join(''),
      );
    if (['--version', '-v'].includes(request.args.at(-1)) && mac.versions[name])
      return ok(mac.versions[name]);
    return ok();
  };

  const check = realCheckDeps({
    platform: 'darwin',
    env,
    home: HOME,
    run,
    exists,
    listFolders: () => [],
    listFiles: () => [],
    readFile: (path) => files.read(path),
    executable: (provider) => {
      const name = provider === 'claude-cli' ? 'claude' : 'codex';
      return [`${BIN}/${name}`, `/opt/homebrew/bin/${name}`].find(exists);
    },
    exclusive: async (task) => {
      mac.lockHolders++;
      try {
        return await task();
      } finally {
        mac.lockHolders--;
      }
    },
  });
  mac.check = check;
  mac.overrides = {
    fetch:
      fetch ??
      (async (url) => {
        mac.downloads.push(url);
        return new Response(latestAnswer(url) ?? PRETEND_DOWNLOAD);
      }),
    files,
    stopGraceMs,
  };
  return mac;
}

function inTime(promise, ms = 20000) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('still not finished')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A runner on a pretend Mac, with its state file in a temporary folder. */
export async function withMacRunner(options, body) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-setup-mac-'));
  const mac = fakeMac(options);
  const runner = new SetupRunner(buildInstallDeps(mac.check, directory, mac.overrides));
  try {
    await inTime(body({ runner, mac, directory }));
  } finally {
    runner.stop();
    await inTime(runner.settled());
    await rm(directory, { recursive: true, force: true });
  }
}

/** Start a run of these items and wait until it ends, or waits on a failed item. */
export async function runItems(runner, items, mode = 'check') {
  runner.start({ items, mode });
  const limit = Date.now() + 10000;
  while (runner.progress().phase === 'running') {
    if (Date.now() > limit) throw new Error('still running');
    await new Promise((resolve) => setImmediate(resolve));
  }
  return runner.progress();
}

export const itemOf = (run, id) => run.items.find((item) => item.id === id);
