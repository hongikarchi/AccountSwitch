// What the engine writes and answers about the accounts is what was recorded, byte for byte: it must be
// able to go on with the files of another version (#389). Invented logins on a scratch computer
// (helpers/accounts.mjs, helpers/engine/recorded.mjs).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  CLAUDE,
  CODEX,
  HOUR,
  MINUTE,
  claudeUsage,
  codexLogin,
  codexUsage,
  computer,
  jwt,
  put,
  until,
} from './helpers/accounts.mjs';
import { compareRecorded } from './helpers/engine/recorded.mjs';
import { engine, engineTests, openPage, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const KNOWN = ['0', '1', '2'].map((digit) => digit.repeat(8));

/** Without what is new at each run: the times, the engine's process, and the ids by `numbered`. */
const alikeBut = (numbered) => (text) =>
  text
    .replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, (id) =>
      KNOWN.includes(id.slice(0, 8)) ? id : numbered(id),
    )
    .replace(/(?<=Claude Code-credentials-)[0-9a-f]{8}/g, numbered)
    .replace(
      /"(checkedAt|at|startedAt|expiresAt|last_refresh)":( ?)"20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/g,
      '"$1":$2"a time"',
    )
    // What a renewal lasts: 3600 s from now.
    .replace(/(?<="expiresAt":) ?\d{13}\b/g, (time) =>
      Math.abs(time - Date.now()) < 2 * HOUR ? '"soon"' : time,
    )
    .replaceAll(RENEWED, 'renewed')
    .replace(/"pid":\d+/, '"pid":0')
    .replace(/((set-aside|refresh-rescue)-[a-z-]+-)\d+/g, '$1time');

const USED = {
  five_hour: { utilization: 12, resets_at: '2036-01-01T00:00:00.123456+00:00' },
  seven_day: { utilization: 40.5, resets_at: '2036-01-02T00:00:00.999999+00:00' },
};

/** For an hour from now. */
const RENEWED = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });

/**
 * The engine on these accounts: A and B of both services besides those of the terminal, unless
 * `list` says otherwise. `work(pc, note)` does things; `note` keeps an answer to compare, together
 * with those files of the terminal's logins that are others than at the last one.
 */
const compareAccounts = (t, work, { list, prepare = () => {}, ...options } = {}) => {
  let pc;
  let ids;
  const alike = alikeBut((id) => {
    if (!ids.includes(id)) ids.push(id);
    return `id ${ids.indexOf(id) + 1}`;
  });
  return compareRecorded(t, {
    prepare: async ({ directory }) => {
      pc = await computer(t, { ...options, at: dirname(directory) });
      // Of the items of the keychain only that of a login set aside has a new name at each run.
      ids = [A, 'original-claude-cli'].map((name) => pc.item(pc.folder(name)).slice(24, 32));
      mkdirSync(pc.profiles);
      const profiles = list ?? [
        { id: A, provider: CLAUDE, label: 'A' },
        { id: B, provider: CODEX, label: 'B' },
      ];
      for (const { id } of profiles) mkdirSync(pc.folder(id));
      const active = { [CLAUDE]: 'default', [CODEX]: 'default' };
      put(join(pc.profiles, 'profiles.json'), { version: 2, profiles, active });
      pc.answers['claude usage'] = () => [200, USED];
      await prepare(pc);
    },
    options: () => pc.engine,
    work: async ({ app, ask }) => {
      pc.use(app, ask, engine);
      const seen = [];
      const files = { ...pc.files(), keychain: join(pc.root, 'keychain.json') };
      const last = {};
      const note = (answer) => {
        const changed = {};
        for (const [name, file] of Object.entries(files)) {
          const text = existsSync(file) ? alike(readFileSync(file, 'utf8')) : null;
          if (text !== last[name]) changed[name] = last[name] = text;
        }
        seen.push([JSON.parse(alike(JSON.stringify(answer))), changed]);
      };
      await work(pc, note);
      await pc.app.close();
      // Only for the test: how the CLIs were started differs in what the engine is.
      rmSync(join(pc.root, 'cli-calls'), { force: true });
      return seen;
    },
    alike,
    named: alike,
  });
};

/** `~/.claude.json` and `.credentials.json` hold more than the login, and all of it stays. */
const claudeLogin = (who, more) => ({
  credentials: {
    claudeAiOauth: {
      accessToken: `${who}-token`,
      refreshToken: `${who}-refresh`,
      expiresAt: 1999999999999,
      scopes: ['user:inference', 'user:profile'],
      subscriptionType: 'max',
      rateLimitTier: null,
    },
    ...more,
  },
  config: {
    numStartups: 12,
    2: 'a name that is a number',
    1: { share: 0.25, tiny: 1e-7, empty: {}, none: [] },
    oauthAccount: { accountUuid: who, emailAddress: `${who}@example.com`, name: '홍길동 "🙂"\n' },
    projects: { 'C:\\work\\한글': { allowedTools: [], history: ['\u2028\u007f\u0001'] } },
    userID: who,
  },
});
/** Of what is given, `credentials` goes into the keychain where the login is there. */
function putClaude(pc, place, { credentials, config }) {
  const files = pc.files(place);
  if (pc.engine.standIns.logins === 'keychain') pc.setItem(place, credentials);
  else writeFileSync(files.credentials, JSON.stringify(credentials));
  // Written by hand, with other spaces than the engine's and a line end.
  writeFileSync(files.config, JSON.stringify(config, null, 4) + '\n');
}

for (const logins of ['files', 'keychain'])
  test(`Claude in ${logins}: there, back, and signed in as somebody else meanwhile`, (t) =>
    compareAccounts(
      t,
      async (pc, note) => {
        note(await pc.api('/select', { provider: CLAUDE, id: A }));
        note((await pc.usage()).rows);
        note(await pc.api('/select', { provider: CLAUDE, id: 'default' }));
        // Another person in the terminal: kept apart when the next account is chosen.
        putClaude(pc, undefined, claudeLogin('other', { mcpOAuth: { server: { token: 'own' } } }));
        note(await pc.api('/select', { provider: CLAUDE, id: A }));
        // Signed out, it cannot be chosen any more.
        note(await pc.api('/logout', { provider: CLAUDE, id: 'default' }));
        note(await pc.signedIn(CLAUDE));
        note(await pc.api('/select', { provider: CLAUDE, id: 'default' }));
        if (logins === 'keychain') pc.cli({ status: { signedIn: true } });
        note(await pc.api('/select', { provider: CLAUDE, id: A }));
        note([await pc.uninstall()]);
      },
      {
        logins,
        prepare(pc) {
          putClaude(pc, undefined, claudeLogin('mine', { mcpOAuth: { server: { token: 'own' } } }));
          putClaude(pc, pc.folder(A), claudeLogin('a'));
          // The invented CLI looks for files only: here it is told what to say, and signs "mine" out.
          if (logins === 'keychain')
            pc.cli({
              status: { signedIn: true },
              claude: `const { readFileSync, writeFileSync } = require('node:fs');
                  const items = JSON.parse(readFileSync(root + '/keychain.json', 'utf8'));
                  const left = Object.entries(items).filter(([, it]) => !it.includes('mine-token'));
                  writeFileSync(root + '/keychain.json', JSON.stringify(Object.fromEntries(left)));
                  writeFileSync(root + '/cli.json', '{"signedIn":false}');`,
            });
        },
      },
    ));

test('Codex: there, back, as another member of the workspace, and signed out', (t) =>
  compareAccounts(
    t,
    async (pc, note) => {
      note(await pc.api('/select', { provider: CODEX, id: B }));
      note(await pc.api('/select', { provider: CODEX, id: 'default' }));
      put(pc.files().auth, codexLogin('mine', { user: 'second member' }));
      note(await pc.api('/select', { provider: CODEX, id: B }));
      note(await pc.api('/select', { provider: CODEX, id: 'default' }));
      rmSync(pc.files().auth);
      note(await pc.api('/select', { provider: CODEX, id: B }));
      note(await pc.api('/select', { provider: CODEX, id: 'default' }));
      note([await pc.uninstall()]);
    },
    {
      prepare(pc) {
        const more = { OPENAI_API_KEY: null, last_refresh: '2026-01-01T00:00:00.123456Z' };
        const login = codexLogin('mine', { user: 'first member', refresh: 'r' });
        writeFileSync(pc.files().auth, JSON.stringify({ ...more, ...login }, null, 2));
        put(pc.files(pc.folder(B)).auth, codexLogin('b'));
      },
    },
  ));

test('a login that is broken, and a switch that is refused, leave every file as it was', (t) =>
  compareAccounts(
    t,
    async (pc, note) => {
      const { config, auth } = pc.files();
      for (const text of ['', '{', '[]', 'null', '"x"', '{"a":1,}', '\ufeff{}']) {
        writeFileSync(config, text);
        writeFileSync(auth, text);
        for (const [provider, id] of [
          [CLAUDE, A],
          [CODEX, B],
        ])
          note(await pc.api('/select', { provider, id }));
      }
      pc.signIn(CLAUDE, 'mine');
      pc.signIn(CODEX, 'mine');
      for (const failing of [0, 1, 2, 3, 4]) {
        pc.plan({ refused: [failing] });
        note(await pc.api('/select', { provider: CLAUDE, id: A }));
        note(await pc.ok(''));
        pc.plan();
        await pc.select(CLAUDE, 'default');
      }
      rmSync(join(pc.root, 'plan'), { force: true });
    },
    {
      prepare(pc) {
        putClaude(pc, undefined, claudeLogin('mine'));
        putClaude(pc, pc.folder(A), claudeLogin('a'));
        put(pc.files().auth, codexLogin('mine'));
      },
    },
  ));

test('a sign-in of the account in use, of another one, and as somebody else', (t) =>
  compareAccounts(
    t,
    async (pc, note) => {
      const mine = { accessToken: 'mine again', refreshToken: 'r', expiresAt: 1999999999999 };
      pc.cli({
        claude: `const { readFileSync, writeFileSync } = require('node:fs');
          const own = process.env.CLAUDE_CONFIG_DIR;
          const folder = own ?? process.env.HOME + '/.claude';
          const who = readFileSync(root + '/who', 'utf8');
          const put = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));
          put(folder + '/.credentials.json', { claudeAiOauth: ${JSON.stringify(mine)} });
          put((own ?? process.env.HOME) + '/.claude.json', { first: 1, oauthAccount: { accountUuid: who }, last: 2 });`,
      });
      for (const [who, provider, id] of [
        ['mine', CLAUDE, 'default'],
        ['somebody else', CLAUDE, 'default'],
        ['a', CLAUDE, A],
        ['', CODEX, 'default'],
        ['', CODEX, B],
      ]) {
        writeFileSync(join(pc.root, 'who'), who);
        note(await pc.api('/login', { provider, id }));
        note(await pc.signedIn(provider));
        note(await pc.ok(''));
      }
      await pc.select(CLAUDE, A);
      writeFileSync(join(pc.root, 'who'), 'another');
      note(await pc.api('/login', { provider: CLAUDE, id: A }));
      note(await pc.signedIn(CLAUDE));
      note(await pc.ok(''));
    },
    {
      prepare(pc) {
        putClaude(pc, undefined, claudeLogin('mine'));
        putClaude(pc, pc.folder(A), claudeLogin('a'));
        put(pc.files().auth, codexLogin('mine'));
      },
    },
  ));

/** Answers to a renewal, by what is odd about them. */
const RENEWALS = {
  whole: [200, { access_token: 'n', refresh_token: 'n+', expires_in: 3600, scope: ' a  b\tc ' }],
  'only a refresh token': [200, { refresh_token: 'n+' }],
  'only an access token': [200, { access_token: 'n', expires_in: '3600', scope: '' }],
  'numbers of another kind': [
    200,
    { access_token: 'n', expires_in: 0, refresh_token: 5, scope: 5 },
  ],
  'no token': [200, { token: 'n' }],
  'no object': [200, '[{"access_token":"n"}]'],
  'no JSON': [200, '<html>'],
  empty: [200, ''],
  refused: [400, { error: 'invalid_grant' }],
  'refused with a code': [401, { error: { code: 'refresh_token_reused' } }],
  'refused by another status': [500, { error: 'invalid_grant' }],
  'another error': [400, { error: 'temporarily_unavailable' }],
};
const odd = Object.keys(RENEWALS);
const idOf = (count) => `11111111-1111-4111-8111-${String(count).padStart(12, '0')}`;

for (const provider of [CLAUDE, CODEX])
  test(`${provider}: a renewal, whatever the service answers`, (t) =>
    compareAccounts(
      t,
      async (pc, note) => {
        const questions = [];
        pc.answers[`${provider.split('-')[0]} renewal`] = ({ body, headers }) => {
          questions.push([body, headers['content-type']]);
          // The old access token stands beside a new refresh token, and is over still.
          const [status, answer] = RENEWALS[body.refresh_token] ?? [503, {}];
          const token = provider === CODEX && answer.access_token && RENEWED;
          return [status, token ? { ...answer, access_token: token, id_token: jwt({}) } : answer];
        };
        const { rows } = await pc.usage();
        // The token itself says when it was made.
        note(rows.map(({ email: _, ...row }) => row));
        note(questions);
        pc.advance(4 * MINUTE);
        note((await pc.usage(true)).rows);
        note(questions.length);
      },
      {
        list: odd.map((label, count) => ({ id: idOf(count), provider, label })),
        prepare(pc) {
          for (const [count, refresh] of odd.entries()) {
            const { credentials, auth } = pc.files(pc.folder(idOf(count)));
            const login = {
              accessToken: 'old',
              refreshToken: refresh,
              expiresAt: 1700000000000,
              subscriptionType: 'pro',
            };
            if (provider === CLAUDE)
              put(credentials, { other: [1], claudeAiOauth: login, last: {} });
            else
              put(auth, { OPENAI_API_KEY: null, ...codexLogin('x', { exp: 1700000000, refresh }) });
          }
        },
      },
    ));

test('a renewed login that cannot be saved is kept beside', (t) =>
  compareAccounts(
    t,
    async (pc, note) => {
      pc.answers['claude renewal'] = () => RENEWALS.whole;
      pc.answers['codex renewal'] = () => [200, { refresh_token: 'n+' }];
      pc.plan({
        refused: [pc.files(pc.folder(A)).credentials, pc.files(pc.folder(B)).auth],
      });
      note((await pc.usage()).rows);
      pc.plan();
      for (const name of ['plan', 'done']) rmSync(join(pc.root, name), { force: true });
    },
    {
      prepare(pc) {
        const login = { accessToken: 'old', refreshToken: 'r', expiresAt: 1700000000000 };
        put(pc.files(pc.folder(A)).credentials, { claudeAiOauth: login });
        put(pc.files(pc.folder(B)).auth, codexLogin('b', { exp: 1700000000, refresh: 'r' }));
      },
    },
  ));

test('the list: names, the order, a removed account and a removed default login', (t) =>
  compareAccounts(t, async (pc, note) => {
    pc.cli({ status: { signedIn: false } });
    const say = async (path, data) => note(await pc.api(path, data));
    await say('', { provider: CLAUDE, label: ' 새 계정 "🙂"\\ \u2028\t' });
    await say('/rename', { provider: CLAUDE, id: A, label: '\u0001 이름\u007f\ufeff' });
    await say('/rename', { provider: CODEX, id: 'default', label: '기본' });
    // An emoji counts as one character for the limit of a name, and as two where it is changed.
    for (const label of ['🙂'.repeat(40), '🙂'.repeat(41), '🙂'.repeat(80), '🙂'.repeat(81)]) {
      await say('', { provider: CODEX, label });
      await say('/rename', { provider: CLAUDE, id: A, label });
    }
    await say('/order', { provider: CODEX, ids: [B, 'default'] });
    await say('/order', { provider: CODEX, ids: ['default'] });
    await say('/remove', { provider: CLAUDE, id: A, deleteLocalData: true });
    await say('/select', { provider: CODEX, id: B });
    await say('/remove', { provider: CODEX, id: 'default', deleteLocalData: true });
    await say('/order', { provider: CODEX, ids: [B] });
    // For the terminal of this system.
    const [cli, folder] = [process.execPath, pc.folder(B)].map((path) => `'${path}'`);
    const isWindows = process.platform === 'win32';
    for (const [asked, command] of [
      [
        { provider: CODEX, id: B },
        (isWindows ? `$env:CODEX_HOME=${folder}; & ${cli}` : `CODEX_HOME=${folder} ${cli}`) +
          ` login -c 'cli_auth_credentials_store="file"' -c 'forced_login_method="chatgpt"'`,
      ],
      [{ provider: CLAUDE, id: 'default' }, `${isWindows ? '& ' : ''}${cli} auth login --claudeai`],
    ])
      assert.deepEqual(await pc.api('/login-command', asked), [200, { command }]);
    await say('/usage-settings', { threshold: 75 });
    await pc.restart();
    note(await pc.ok(''));
    note([await pc.uninstall()]);
  }));

test('auto switch', (t) =>
  compareAccounts(
    t,
    async (pc, note) => {
      pc.answers['claude usage'] = ({ token }) => [200, claudeUsage(0, token === 'mine' ? 95 : 5)];
      pc.answers['codex usage'] = ({ token }) => [200, codexUsage(token === 'mine' ? 95 : 5)];
      await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
      await until(async () => {
        const { active } = await pc.ok('');
        return active[CLAUDE] === A && active[CODEX] === B;
      }, 'both switches');
      note(await pc.ok(''));
      const { autoSwitch } = await until(async () => {
        const usage = await pc.usage();
        return usage.autoSwitch.last?.provider === CODEX && usage;
      }, 'the word of the last switch');
      note(autoSwitch);
    },
    {
      prepare(pc) {
        pc.signIn(CLAUDE, 'mine');
        pc.signIn(CODEX, 'mine');
        pc.signIn(CLAUDE, 'a', A);
        pc.signIn(CODEX, 'b', B);
      },
    },
  ));

const week = 604800;
const window = (used_percent, more) => ({ used_percent, ...more });
const limit = (display_name, more) => ({ percent: 5, scope: { model: { display_name } }, ...more });
/** Answers about the use, odd ones first of all. */
const USAGES = {
  [CLAUDE]: [
    {},
    { five_hour: null, seven_day: null, limits: null },
    { five_hour: { utilization: 0.1 + 0.2, resets_at: null }, seven_day: { utilization: 100 } },
    { five_hour: { utilization: 1e21, resets_at: '' }, seven_day: { utilization: -0 } },
    { five_hour: { utilization: 99.999999999, resets_at: '2026-02-28T23:59:59.9999Z' } },
    { five_hour: { utilization: 12, resets_at: '2026-10-01T09:00:00+09:00' } },
    { five_hour: { utilization: 12, resets_at: '2026-10-01' } },
    { five_hour: { utilization: '12' } },
    { five_hour: { resets_at: null } },
    { five_hour: [] },
    { seven_day: 'x' },
    { five_hour: { utilization: 1, resets_at: 5 } },
    { limits: {} },
    { limits: Array.from({ length: 12 }, (_, count) => limit(`M${count}`)) },
    { limits: [limit(''), limit('x'.repeat(41)), limit('🙂'.repeat(20)), limit('🙂'.repeat(21))] },
    {
      limits: [limit('a', { resets_at: 1791066305 }), limit('b', { resets_at: 0.5 }), null, [], 1],
    },
    { limits: [limit('a', { percent: '5' }), limit('b', { resets_at: {} }), limit(5), limit('c')] },
    '{"five_hour":{"utilization":1.50e1,"resets_at":null},"five_hour":{"utilization":2.0}}',
    '{"five_hour":{"utilization":"\\ud83d\\ude42"}}',
  ],
  [CODEX]: [
    {},
    { rate_limit: null },
    { rate_limit: {} },
    { rate_limit: { primary_window: null, secondary_window: null } },
    { email: 'told@example.com', plan_type: 'team', rate_limit: { limit_reached: true } },
    { email: '', plan_type: '' },
    { email: 5 },
    { plan_type: null },
    { rate_limit: { limit_reached: 'yes' } },
    { rate_limit: { limit_reached: null } },
    { rate_limit: { primary_window: window(5) } },
    { rate_limit: { primary_window: window(5, { limit_window_seconds: 18000 }) } },
    { rate_limit: { secondary_window: window(5, { limit_window_seconds: week, reset_at: 0 }) } },
    {
      rate_limit: {
        primary_window: window(100, { limit_window_seconds: 18000, reset_at: 1791066305 }),
        secondary_window: window(7, { limit_window_seconds: week, reset_at: 1791066305.25 }),
      },
    },
    {
      rate_limit: {
        primary_window: window(1, { limit_window_seconds: week }),
        secondary_window: window(2, { limit_window_seconds: 2 * week }),
      },
    },
    {
      rate_limit: {
        primary_window: window(1, { limit_window_seconds: 18000 }),
        secondary_window: window(2, { limit_window_seconds: 3600 }),
      },
    },
    { rate_limit: { primary_window: window('5') } },
    { rate_limit: { primary_window: window(5, { limit_window_seconds: null }) } },
    { rate_limit: [] },
    { rate_limit: { primary_window: window(5, { limit_window_seconds: 518400, reset_at: null }) } },
  ],
};
/** Those of no form at all: their `error` is a text of the reader, and only its being there counts. */
const UNREADABLE = ['', '<html>', '[]', 'null', '5', '"x"', '{'];

for (const provider of [CLAUDE, CODEX])
  test(`${provider}: the use, whatever the service answers`, (t) => {
    const answers = [...USAGES[provider], ...UNREADABLE];
    return compareAccounts(
      t,
      async (pc, note) => {
        pc.answers[`${provider.split('-')[0]} usage`] = ({ token }) => [200, answers[token]];
        const { rows } = await pc.usage();
        assert.equal(rows.length, answers.length + 2);
        for (const { error, ...row } of rows) note({ ...row, failed: Boolean(error) });
        // Numbers that were read stand while a later answer cannot be.
        pc.answers[`${provider.split('-')[0]} usage`] = () => [503, {}];
        pc.advance(HOUR);
        for (const row of (await pc.usage()).rows) note(row);
      },
      {
        list: answers.map((_, count) => ({ id: idOf(count), provider, label: 'x' })),
        prepare(pc) {
          for (const count of answers.keys()) {
            const { credentials, auth } = pc.files(pc.folder(idOf(count)));
            if (provider === CODEX) put(auth, codexLogin(String(count)));
            else put(credentials, { claudeAiOauth: { accessToken: String(count) } });
          }
        },
      },
    );
  });

const compared = { skip: engine === 'node' && 'asks the Rust engine too' };
for (const [first, second] of [
  ['node', 'rust'],
  ['rust', 'node'],
  ['rust', 'rust'],
]) {
  /** The first engine, with a login of each service that is over. */
  const running = async (t) => {
    const pc = await computer(t, { prepare: (pc) => void (pc.engine.by = first) });
    const over = { expiresAt: 1700000000000, refreshToken: 'r' };
    pc.signIn(CLAUDE, 'a', await pc.add(CLAUDE, 'A'), over);
    pc.signIn(CODEX, 'b', await pc.add(CODEX, 'B'), { exp: 1700000000, refresh: 'r' });
    // Slowly, so that whoever else would ask does it meanwhile.
    pc.answers['claude renewal'] = () => sleep(1000, RENEWALS.whole);
    pc.answers['codex renewal'] = () =>
      sleep(1000, [200, { access_token: RENEWED, refresh_token: 'n+' }]);
    const renewals = (service) => pc.asked.filter(({ what }) => what === `${service} renewal`);
    return { pc, renewals };
  };

  test(
    `${first} runs: a start of ${second} takes it, and nothing is renewed twice`,
    compared,
    async (t) => {
      const { pc, renewals } = await running(t);
      const other = await startEngine({ ...pc.engine, by: second });
      assert.equal(other.line, `AccountSwitch attached: ${pc.app.launchUrl}`);
      const ask = await openPage(other);
      await other.close();
      await Promise.all([ask('GET', '/api/v1/accounts/usage'), pc.usage()]);
      assert.deepEqual([renewals('claude').length, renewals('codex').length], [1, 1]);
    },
  );

  // As when both begin in the same moment. Codex CLI has no lock that could keep them apart.
  test(
    `${first} and ${second} at once: Claude Code's lock lets one of them renew`,
    compared,
    async (t) => {
      const { pc, renewals } = await running(t);
      rmSync(join(pc.directory, 'launch.json'));
      const other = await startEngine({ ...pc.engine, by: second });
      try {
        const ask = await openPage(other);
        await Promise.all([ask('GET', '/api/v1/accounts/usage'), pc.usage()]);
      } finally {
        await other.close();
      }
      assert.deepEqual(
        renewals('claude').map(({ body }) => body.refresh_token),
        ['r'],
      );
      const [id] = (await pc.ok('')).profiles.map((profile) => profile.id);
      assert.equal(pc.login(CLAUDE, id)[0], 'n');
    },
  );
}
