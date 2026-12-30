// A scratch computer with invented accounts of Claude Code and Codex CLI, for the tests that ask an
// engine about them (SPEC 2). No real login is read, written or sent: the home, the CLIs, the
// services, the macOS keychain and the clock are stand-ins.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listen } from '../../src/server/listen.ts';
import { openPage, startEngine, written } from './engine/start-engine.mjs';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const CLAUDE = 'claude-cli';
export const CODEX = 'codex-cli';
const TERMINAL_ITEM = 'Claude Code-credentials';
const FAKE_SECURITY = fileURLToPath(new URL('fake-security.mjs', import.meta.url));

export const put = (file, value) => writeFileSync(file, JSON.stringify(value));
export const get = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const jwt = (claims) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
/** What `look` gives, once that is something. */
export async function until(look, what = look) {
  for (const late = Date.now() + 30_000; ; await sleep(20)) {
    const found = await look();
    if (found) return found;
    if (Date.now() > late) throw new Error(`This did not come: ${what}`);
  }
}

// `node auth …` stands in for Claude Code and `node login …` for Codex CLI, in the folder where the
// engine runs. Asked for the status it says `signedIn` of cli.json, or without that whether there is
// a login; with `waitsFor` only once that file is there. The rest does what the test wrote with
// `cli`, or signs in as "new" or out at once.
const program = (root) => `
  const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
  const { basename, join } = require('node:path');
  setTimeout(() => process.exit(3), 60_000).unref();
  const root = ${JSON.stringify(root)};
  const claude = basename(process.argv[1]) === 'auth';
  const own = process.env[claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'];
  const folder = own ?? join(process.env.HOME, claude ? '.claude' : '.codex');
  const file = join(folder, claude ? '.credentials.json' : 'auth.json');
  const args = process.argv.slice(2);
  const says = JSON.parse(readFileSync(join(root, 'cli.json'), 'utf8'));
  const isStatus = args[0] === 'status';
  // macOS puts this one into the environment of every program by itself.
  const { __CF_USER_TEXT_ENCODING, ...env } = process.env;
  const line = { isStatus, pid: process.pid, args: [basename(process.argv[1]), ...args], env };
  appendFileSync(join(root, 'cli-calls'), JSON.stringify(line) + '\\n');
  while (isStatus && says.waitsFor && !existsSync(join(root, says.waitsFor)))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  if (isStatus) {
    const signedIn = says.signedIn ?? existsSync(file);
    // Ended before all is written, macOS would drop the rest.
    if (typeof signedIn === 'string')
      return process.stdout.write(signedIn, () => process.exit(says.code ?? 0));
    if (claude) console.log(JSON.stringify({ loggedIn: signedIn, authMethod: 'claude.ai' }));
    else console.error(signedIn ? 'Logged in using ChatGPT' : 'Not logged in');
    process.exit(signedIn ? 0 : 1);
  }
  const signIn = (who) => {
    const put = (file, value) => writeFileSync(file, JSON.stringify(value));
    if (typeof who === 'object') return put(file, who);
    if (!claude) return put(file, { tokens: { access_token: who, account_id: who } });
    put(file, { claudeAiOauth: { accessToken: who } });
    put(join(own ?? process.env.HOME, '.claude.json'), { oauthAccount: { accountUuid: who } });
  };
  const signOut = () => rmSync(file, { force: true });
  const does = join(root, claude ? 'claude-does.js' : 'codex-does.js');
  if (existsSync(does)) new Function('require', 'signIn', 'signOut', 'args', 'root', readFileSync(does, 'utf8'))(require, signIn, signOut, args, root);
  else if (args.includes('logout') || line.args[0] === 'logout') signOut();
  else signIn('new');
`;

/**
 * `logins` is where Claude Code keeps its login: 'files' as on Windows, or 'keychain' as on macOS.
 * `minute` is how many milliseconds a minute of the engine takes. Everything is gone after the test
 * `t`. In the folder `at`, which somebody else takes away, no engine is started: `use` takes one.
 */
export async function computer(
  t,
  { logins = 'files', data = 'data', minute, env, prepare = () => {}, at: given } = {},
) {
  const root = given ?? realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-accounts-')));
  const at = (name) => join(root, name);
  const home = at('home');
  const directory = at(data);
  for (const folder of ['home', data, 'home/.claude', 'home/.codex'])
    mkdirSync(at(folder), { recursive: true });
  for (const name of ['auth', 'login', 'logout']) writeFileSync(at(name), program(root));
  put(at('cli.json'), {});

  const asked = [];
  const answers = { ...ANSWERS };
  const service = await listen(async (request, response) => {
    const text = (await request.toArray()).join('');
    const question = {
      what: OF_PATH[request.url] ?? request.url,
      token: request.headers.authorization?.replace('Bearer ', ''),
      headers: request.headers,
      ...(text && { body: JSON.parse(text) }),
    };
    asked.push(question);
    const [status, body, headers] = await (answers[question.what] ?? (() => [404, {}]))(question);
    response.writeHead(status, headers);
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  const here = `http://127.0.0.1:${service.address().port}`;

  let app;
  t.after(async () => {
    try {
      await app?.close().catch(() => {});
    } finally {
      service.closeAllConnections();
      service.close();
      if (!given) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
  const engine = {
    directory,
    home,
    cwd: root,
    env: {
      ACCOUNTSWITCH_CLAUDE_PATH: process.execPath,
      ACCOUNTSWITCH_CODEX_PATH: process.execPath,
      FAKE_KEYCHAIN_FILE: at('keychain.json'),
      FAKE_KEYCHAIN_FAULT: at('keychain-fault.json'),
      ...env,
    },
    standIns: {
      logins,
      addresses: Object.fromEntries(SERVICES.map((address) => [address, here])),
      clock: at('clock'),
      held: at('held'),
      tried: at('tried'),
      minute,
      writes: { plan: at('plan'), done: at('done') },
      programs: { security: FAKE_SECURITY },
    },
  };

  const profiles = join(directory, 'profiles');
  /** Where the login of an account is: `place` is its folder, undefined for the one of the terminal. */
  const files = (place) => ({
    credentials: join(place ?? join(home, '.claude'), '.credentials.json'),
    config: join(place ?? home, '.claude.json'),
    auth: join(place ?? join(home, '.codex'), 'auth.json'),
  });
  const item = (place) => {
    if (place === undefined) return `${TERMINAL_ITEM}/accountswitch-test`;
    const digest = createHash('sha256').update(place.normalize('NFC')).digest('hex');
    return `${TERMINAL_ITEM}-${digest.slice(0, 8)}/accountswitch-test`;
  };
  const items = () => (existsSync(at('keychain.json')) ? get(at('keychain.json')) : {});

  const pc = {
    root,
    home,
    directory,
    profiles,
    files,
    /** What the services were asked, in order. `answers` says how each question is answered. */
    asked,
    answers,
    engine,
    /** Starts the engine, or starts it again after `close`, a stop or an end of its own. */
    async start(by = engine.by) {
      const started = await startEngine({ ...engine, by });
      return pc.use(started, await openPage(started), by);
    },
    /** Asks this engine from now on, which runs with `engine`. */
    use(started, ask, by) {
      app = started;
      engine.by = by;
      return Object.assign(pc, { app, ask });
    },
    /** Ends the engine and starts another: it knows what is saved. */
    async restart() {
      await app.close().catch(() => {});
      return pc.start();
    },
    /** What the uninstaller has the engine do; the engine's line, once it has ended. */
    async uninstall() {
      await app.close();
      app = await startEngine({ ...engine, options: ['--restore-default-login'] });
      await app.close();
      return app.line;
    },
    /** [status, JSON] of an address of the accounts: asked with `data`, else read. */
    api: (path, data) => pc.ask(data ? 'POST' : 'GET', '/api/v1/accounts' + path, data),
    /** The JSON of one that must work. */
    async ok(path, data) {
      const [status, answer] = await pc.api(path, data);
      assert.ok(status < 300, `${path}: ${status} ${JSON.stringify(answer)}`);
      return answer;
    },
    async refused(path, data, code, expected = 409) {
      assert.deepEqual(await pc.api(path, data), [expected, { code }], path);
    },
    /** A new account; its folder is `profiles`/<id>. */
    add: async (provider, label) => (await pc.ok('', { provider, label })).id,
    select: (provider, id) => pc.ok('/select', { provider, id }),
    folder: (id) => join(profiles, id),
    /** The rows of the usage, by account. */
    async usage(refresh = false) {
      const { accounts, ...rest } = await pc.ok('/usage' + (refresh ? '?refresh=1' : ''));
      const byId = Object.fromEntries(accounts.map((row) => [`${row.provider}:${row.id}`, row]));
      const of = (provider, id = 'default') => byId[`${provider}:${id}`];
      return { ...rest, rows: accounts, of };
    },
    /** Signs somebody invented in, in the terminal or in the folder of an account. */
    signIn(provider, who, id, more) {
      const place = id && pc.folder(id);
      const { credentials, config, auth } = files(place);
      if (provider === CODEX) return put(auth, codexLogin(who, more));
      const login = { claudeAiOauth: { accessToken: who, ...more } };
      if (logins === 'keychain') pc.setItem(place, login);
      else put(credentials, login);
      put(config, { oauthAccount: { accountUuid: who, emailAddress: `${who}@example.com` } });
    },
    /** Who is signed in there: the token and, of Claude Code, the name. */
    login(provider, id) {
      const place = id && pc.folder(id);
      const { credentials, config, auth } = files(place);
      if (provider === CODEX) return get(auth).tokens.access_token;
      const { claudeAiOauth } = logins === 'keychain' ? pc.getItem(place) : get(credentials);
      return [claudeAiOauth.accessToken, get(config).oauthAccount.accountUuid];
    },
    /** The name of the keychain item of a folder. */
    item,
    setItem: (place, value) =>
      put(at('keychain.json'), { ...items(), [item(place)]: JSON.stringify(value) }),
    getItem: (place) => {
      const found = items()[item(place)];
      return found && JSON.parse(found);
    },
    /** How changes of a keychain item fail (fake-security.mjs), until told otherwise. */
    keychainFails: (fails, place) =>
      put(at('keychain-fault.json'), { service: item(place).split('/')[0], fails }),
    keychainFailed: () => get(at('keychain-fault.json')).failed ?? 0,
    /** What the CLIs say and do from now on: code that has `signIn`, `signOut`, `args` and `root`. */
    cli({ status, claude, codex }) {
      if (status !== undefined) put(at('cli.json'), status);
      if (claude !== undefined) writeFileSync(at('claude-does.js'), claude);
      if (codex !== undefined) writeFileSync(at('codex-does.js'), codex);
    },
    /** How the CLIs were started: to sign in or out, or for the status. */
    cliCalls: (isStatus = false) =>
      written(at('cli-calls')).filter((call) => call.isStatus === isStatus),
    /** The clock of the engine goes on. */
    advance: (ms) => writeFileSync(at('clock'), String(pc.ahead() + ms)),
    ahead: () => (existsSync(at('clock')) ? Number(readFileSync(at('clock'), 'utf8')) : 0),
    /** As while another program holds this file open, until what this gives is called. */
    hold(file) {
      writeFileSync(at('held'), realpathSync(file));
      return () => rmSync(at('held'));
    },
    /** How often the engine tried to replace the files that were held. */
    triedHeld: () => (existsSync(at('tried')) ? readFileSync(at('tried'), 'utf8').length : 0),
    /** What happens to the writes from now on (node-engine.mjs); nothing, without a plan. */
    plan(plan) {
      for (const name of ['done', 'plan']) rmSync(at(name), { force: true });
      if (plan) put(at('plan'), plan);
    },
    /**
     * After the engine was cut off: another one, a minute later, when Claude Code's locks that were
     * left behind no longer count.
     */
    async startLater() {
      await app.close().catch(() => {});
      const past = new Date(Date.now() - 2 * MINUTE);
      const places = [
        undefined,
        ...pc
          .names()
          .filter((name) => !name.includes('.'))
          .map(pc.folder),
      ];
      for (const place of places) {
        const own = place ?? join(home, '.claude');
        for (const lock of [
          join(own, '.oauth_refresh.lock'),
          own + '.lock',
          files(place).config + '.lock',
        ])
          if (existsSync(lock)) utimesSync(lock, past, past);
      }
      return pc.start();
    },
    /** The files that were written, or were to be, since the plan. */
    planned: () =>
      existsSync(at('done')) ? readFileSync(at('done'), 'utf8').trim().split('\n') : [],
    /** What the page knows of the last sign-in or sign-out of a service. */
    signingIn: async (provider) => (await pc.ok('/login')).find((row) => row.provider === provider),
    /** The same once that has ended. */
    signedIn: (provider) =>
      until(async () => {
        const row = await pc.signingIn(provider);
        return !['running', 'stopping'].includes(row.state) && row;
      }, 'the end of a sign-in'),
    /** Signs an account in as the person that `cli` says, to the end; how it ended. */
    async signInAgain(provider, id) {
      await pc.ok('/login', { provider, id });
      return (await pc.signedIn(provider)).state;
    },
    /** Auto switch has looked at the accounts once more, from its beginning to its end. */
    async checked() {
      const sign = join(directory, 'low-usage', 'prompt');
      mkdirSync(join(sign, '..'), { recursive: true });
      // Each look ends with taking the hook's sign away. The first may have begun before.
      for (let looks = 0; looks < 2; looks++) {
        writeFileSync(sign, '');
        await until(() => !existsSync(sign), 'a look of auto switch');
      }
    },
    /** The logins that were set aside, each as `login` gives them. */
    aside: (provider) =>
      pc
        .names()
        .filter((name) => name.startsWith(`set-aside-${provider}-`))
        .map((name) => pc.login(provider, name)),
    names: (folder = profiles) => readdirSync(folder).sort(),
  };
  await prepare(pc);
  return given ? pc : pc.start();
}

const SERVICES = [
  'https://api.anthropic.com',
  'https://chatgpt.com',
  'https://platform.claude.com',
  'https://auth.openai.com',
];
const OF_PATH = {
  '/api/oauth/usage': 'claude usage',
  '/backend-api/wham/usage': 'codex usage',
  '/backend-api/wham/rate-limit-reset-credits': 'codex resets',
  '/v1/oauth/token': 'claude renewal',
  '/oauth/token': 'codex renewal',
};
/** How the services answer unless a test says otherwise. */
const ANSWERS = {
  'claude usage': () => [200, claudeUsage(12, 40)],
  'codex usage': () => [200, codexUsage(10)],
  'claude renewal': () => [503, {}],
  'codex renewal': () => [503, {}],
};
const later = (ms) => new Date(Date.now() + ms).toISOString();
export const claudeUsage = (session, weekly) => ({
  five_hour: { utilization: session, resets_at: later(HOUR) },
  seven_day: { utilization: weekly, resets_at: later(50 * HOUR) },
});
export const codexUsage = (percent, more) => ({
  rate_limit: {
    limit_reached: false,
    primary_window: { used_percent: percent, limit_window_seconds: 604800, reset_at: 1791066305 },
    secondary_window: null,
  },
  ...more,
});

/** auth.json: `exp` in seconds makes the token one that ends, `user` names a member of a workspace. */
export function codexLogin(who, { exp, user, workspace = who, refresh, plan } = {}) {
  const auth = { chatgpt_user_id: user, chatgpt_plan_type: plan };
  return {
    tokens: {
      access_token: exp ? jwt({ exp, who }) : who,
      account_id: workspace,
      id_token: jwt({ email: `${who}@example.com`, 'https://api.openai.com/auth': auth }),
      ...(refresh && { refresh_token: refresh }),
    },
  };
}
