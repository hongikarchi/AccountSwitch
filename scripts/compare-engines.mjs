import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { accountIds, AccountProfiles } from '../src/core/accounts/account-profiles.ts';
import { AccountUsageService } from '../src/core/accounts/account-usage.ts';
import { claudeKeychainService, macKeychain } from '../src/core/accounts/keychain.ts';
import { providers } from '../src/core/providers.ts';
import { SecretStore } from '../src/core/secret-store.ts';
import { dataFolder } from '../src/server/data-folder.ts';
import { withoutLogin } from './without-login.mjs';

// Whether the Rust engine and the Node engine show the same accounts and keys (#442, ADR-060):
//
//   node scripts/compare-engines.mjs [--data <data folder>] [--engine <Rust engine>]
//
// Without the options: the data folder of the installed app, and the engine in release/engine. It ends
// with 0 when both show the same, 1 when they differ, and 2 when it could not compare.
//
// It cannot renew a login, sign anybody out or change what it reads. The files are read once, into a
// folder of its own that is deleted at the end, and each engine gets only that copy, in which every
// token of a login is made up of x: neither engine is told where the real ones are, and neither has
// anything that a service would take. The stored keys are copied as they are, still encrypted. The
// Rust engine is started without its server and says what is in the files; the code of the Node engine
// runs here, with nothing to ask a service with. The keychain of macOS is only read. What is printed
// are counts, states and names of fields, never what is in them.

const windows = process.platform === 'win32';
const { data, engine } = parseArgs({
  options: {
    data: { type: 'string', default: dataFolder() },
    engine: {
      type: 'string',
      default: fileURLToPath(
        new URL(`../release/engine/AccountSwitch-engine${windows ? '.exe' : ''}`, import.meta.url),
      ),
    },
  },
}).values;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-compare-')));
process.on('exit', () =>
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(2));

let damaged = 0;
/** What the files say, with no login in it: pairs of a path below the copy and its text. */
function read() {
  const files = [];
  const keep = (to, text) => {
    const hidden = withoutLogin(text);
    if (hidden === undefined) damaged++;
    files.push([to, hidden ?? '{']);
  };
  const login = (from, to) => existsSync(from) && keep(to, readFileSync(from, 'utf8'));
  const keychain = process.platform === 'darwin' ? macKeychain() : undefined;
  /** `folder` as Claude Code knows it: undefined for the login of the terminal. */
  const credentials = (folder, file, to) => {
    const found = keychain?.get(claudeKeychainService(folder));
    if (found === undefined) login(file, to);
    else keep(to, found);
  };
  const home = homedir();
  credentials(
    undefined,
    join(home, '.claude', '.credentials.json'),
    'home/.claude/.credentials.json',
  );
  login(join(home, '.claude.json'), 'home/.claude.json');
  login(join(home, '.codex', 'auth.json'), 'home/.codex/auth.json');

  const profiles = join(realpathSync(data), 'profiles');
  const list = join(profiles, 'profiles.json');
  if (existsSync(list)) files.push(['data/profiles/profiles.json', readFileSync(list, 'utf8')]);
  for (const name of existsSync(profiles) ? readdirSync(profiles) : []) {
    const folder = join(profiles, name);
    // Not the logins that were set aside, which neither engine shows.
    if (!/^(default-|[0-9a-f]{8}-)/i.test(name) || !lstatSync(folder).isDirectory()) continue;
    const to = `data/profiles/${name}`;
    credentials(folder, join(folder, '.credentials.json'), `${to}/.credentials.json`);
    login(join(folder, '.claude.json'), `${to}/.claude.json`);
    login(join(folder, 'auth.json'), `${to}/auth.json`);
  }
  return files;
}

/** One copy for each engine, since the list of an earlier version is written anew when it is opened. */
function copy(name, files) {
  const at = (path) => join(scratch, name, path);
  for (const folder of ['home/.claude', 'home/.codex', 'data/profiles'])
    mkdirSync(at(folder), { recursive: true });
  for (const [path, text] of files) {
    mkdirSync(join(at(path), '..'), { recursive: true });
    writeFileSync(at(path), text);
  }
  const keys = join(data, 'secrets.json');
  if (existsSync(keys)) copyFileSync(keys, at('data/secrets.json'));
  writeFileSync(at('data/only-a-copy'), '');
  return { home: at('home'), directory: at('data') };
}

/** What the Rust engine says there is, or undefined when it cannot open it. */
function rust({ home, directory }) {
  // Another engine would not know the options and start as an app does.
  if (!readFileSync(engine).includes('made by scripts/compare-engines.mjs'))
    throw new Error('This engine cannot show a copy: build the Rust one first');
  const shown = (option, env) => {
    const { status, stdout } = spawnSync(engine, [option], {
      env: { ...process.env, ACCOUNTSWITCH_DATA: directory, ...env },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
    });
    return status === 0 ? JSON.parse(stdout) : undefined;
  };
  // In this home nobody is signed in but the copies. `USER` is for the keychain of macOS, which has
  // nothing under this name. The key that opens the keys is kept for the real user.
  const nobody = { HOME: home, USERPROFILE: home, USER: 'accountswitch-compare' };
  return { ...shown('--show-accounts', nobody), keys: shown('--show-keys') };
}

/** The same of the Node engine. */
async function node({ home, directory }) {
  const keys = await new SecretStore({ directory }).list();
  let profiles;
  try {
    profiles = new AccountProfiles(join(directory, 'profiles'), () => false);
  } catch {
    return { keys };
  }
  const usage = new AccountUsageService({
    profiles,
    file: join(directory, 'profiles', 'usage-settings.json'),
    home,
    fetch: () => Promise.reject(new Error('No service is asked')),
  });
  const accounts = [];
  for (const provider of providers)
    for (const id of accountIds(profiles.list(), provider)) {
      const row = await usage.get(provider, id).catch(() => ({ provider, id, state: 'failed' }));
      // Its use would have been asked for now.
      accounts.push(row.state === 'error' ? { ...row, state: 'signed-in' } : row);
    }
  return { list: profiles.list(), accounts, keys };
}

const ACCOUNT = ['provider', 'id', 'state', 'signedIn', 'email', 'plan', 'loginEndsAt'];
let differences = 0;
/** Prints a line for each pair, in which `state` says what an engine has. */
function compare(what, ours, theirs, fields, state) {
  for (let at = 0; at < Math.max(ours.length, theirs.length); at++) {
    const [one, other] = [ours[at], theirs[at]];
    const all = fields ?? Object.keys({ ...one, ...other });
    const differ = all.filter((it) => JSON.stringify(one?.[it]) !== JSON.stringify(other?.[it]));
    if (differ.length) differences++;
    const states = [one, other].map((it) => (it ? state(it) : 'missing').padEnd(15));
    const end = differ.length ? 'different: ' + differ.join(', ') : 'same';
    console.log(`${`${what} ${at + 1}`.padEnd(13)} ${states.join(' ')} ${end}`);
  }
}

try {
  const files = read();
  const ours = rust(copy('rust', files));
  const theirs = await node(copy('node', files));
  console.log(`${''.padEnd(13)} ${'Rust engine'.padEnd(15)} Node engine`);
  const whole = (it) => [{ list: it.list }];
  compare('list', whole(ours), whole(theirs), undefined, (it) => (it.list ? 'opened' : 'failed'));
  compare('account', ours.accounts ?? [], theirs.accounts ?? [], ACCOUNT, (it) => it.state);
  const store = ({ keys }) => [{ failed: !keys, supported: keys?.supported, error: keys?.error }];
  compare('key store', store(ours), store(theirs), undefined, (it) =>
    it.failed || it.error ? 'failed' : 'opened',
  );
  const [our, their] = [ours, theirs].map((it) => it.keys?.entries ?? []);
  compare('key', our, their, undefined, (it) => (it.stored ? 'stored' : 'empty'));
  if (damaged) console.log(`Login files that are no JSON, for both the same: ${damaged}`);
  console.log(differences ? `Different: ${differences}` : 'Both show the same.');
  process.exitCode = differences ? 1 : 0;
} catch (error) {
  // Only the kind: a message can hold a path, and that the name of the user.
  const isOurs = /^This engine/.test(error.message);
  console.error('Not compared: ' + (isOurs ? error.message : (error.code ?? error.name)));
  process.exitCode = 2;
}
