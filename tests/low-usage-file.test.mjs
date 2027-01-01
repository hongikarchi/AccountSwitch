// The file that says that the Claude account in use runs short, and the reading a prompt gives cause
// for (SPEC 2.3 and 3.11, ADR-048), asked of a whole engine on a scratch computer
// (helpers/accounts.mjs). The hook that reads the file is in low-usage.test.mjs.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  CLAUDE,
  CODEX,
  HOUR,
  MINUTE,
  claudeUsage,
  codexUsage,
  computer,
  get,
  put,
  until,
} from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { hooksOf, switchFacts } from './helpers/setup-facts.mjs';

const { test } = engineTests();

/** The switch of the notice: the engine looks for the hook. */
function notice(pc, on) {
  const hook = join(pc.home, '.claude', 'skills', switchFacts.lowUsageNotice.script);
  put(
    join(pc.home, '.claude', 'settings.json'),
    on ? { hooks: hooksOf(switchFacts.lowUsageNotice, hook) } : {},
  );
}

/**
 * A computer with the notice on, Claude accounts by name, each signed in under that name (`main` in
 * the terminal), and what the service says of each: [session, weekly] or an answer.
 */
async function accounts(t, used, more) {
  const pc = await computer(t, more);
  const ids = { main: 'default' };
  for (const name of Object.keys(used)) {
    if (name !== 'main') ids[name] = await pc.add(CLAUDE, name);
    pc.signIn(CLAUDE, name, name === 'main' ? undefined : ids[name]);
  }
  pc.answers['claude usage'] = ({ token }) => {
    const [session, weekly] = used[token];
    if (session >= 200) return used[token];
    return [200, typeof session === 'number' ? claudeUsage(session, weekly) : used[token][0]];
  };
  notice(pc, true);
  const file = join(pc.directory, 'low-usage', 'account.json');
  return {
    pc,
    ids,
    file,
    /** What the file says now. */
    low: () => (existsSync(file) ? get(file) : undefined),
    /** The same once every account was read anew. */
    async look() {
      pc.advance(3 * MINUTE);
      const { rows } = await pc.usage();
      return { low: existsSync(file) ? get(file) : undefined, rows };
    },
    /** As auto switch finds it, which itself looks only once a minute. */
    settings: (settings) => put(join(pc.profiles, 'usage-settings.json'), settings),
  };
}
const names = ({ low }) => low.others.map(({ name }) => name);

test('the file is there while the account in use runs short, and says only what is needed', async (t) => {
  const used = { main: [40, 91], other: [20, 10], third: [5, 96] };
  const { pc, ids, file, look, low } = await accounts(t, used, {
    // One that an engine before has left.
    prepare({ directory }) {
      mkdirSync(join(directory, 'low-usage'));
      writeFileSync(join(directory, 'low-usage', 'account.json'), '{}');
    },
  });
  await pc.add(CODEX, '다른 서비스');
  await pc.ok('/rename', { provider: CLAUDE, id: ids.other, label: '개인 계정' });
  const { rows } = await look();
  const [main, other] = rows;
  assert.deepEqual(low(), {
    pid: pc.app.pid,
    id: 'default',
    name: '기본 계정',
    checkedAt: main.checkedAt,
    limits: [{ limit: 'sevenDay', usedPercent: 91, resetsAt: main.weekly.resetsAt }],
    others: [{ name: '개인 계정', checkedAt: other.checkedAt, usedPercent: 20 }],
  });
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(low()));
  await pc.ok('/rename', { provider: CLAUDE, id: 'default', label: '회사 계정' });
  assert.equal((await look()).low.name, '회사 계정');
  // Both limits are told, the shorter one first.
  used.main = [100, 91];
  assert.deepEqual(
    (await look()).low.limits.map(({ limit }) => limit),
    ['fiveHour', 'sevenDay'],
  );
  // It goes as soon as the account in use has room.
  await pc.select(CLAUDE, ids.other);
  assert.equal(low(), undefined);
  await pc.select(CLAUDE, 'default');
  assert.ok(low());
  used.main = [40, 89.9];
  assert.equal((await look()).low, undefined);
  // A limit without a refill time could not be told once per refill.
  used.main = [{ seven_day: { utilization: 95, resets_at: null } }];
  assert.equal((await look()).low, undefined);
  used.main = [95, 95];
  assert.ok((await look()).low);
  rmSync(pc.files().credentials);
  assert.equal((await look()).low, undefined);
});

test('one that an earlier start left goes, and with the notice off nothing is made', async (t) => {
  const { pc, file, look } = await accounts(t, { main: [40, 91] });
  notice(pc, false);
  assert.equal((await look()).low, undefined);
  assert.equal(existsSync(join(file, '..')), false);
  notice(pc, true);
  assert.ok((await look()).low);
  await pc.app.close();
  assert.ok(existsSync(file));
  notice(pc, false);
  await pc.start();
  assert.equal((await look()).low, undefined);
});

test('an account has room only when it is signed in and its last numbers are under 80 %', async (t) => {
  const used = { main: [95, 10], other: [10, 10], third: [5, 60] };
  const { pc, ids, look } = await accounts(t, used);
  assert.deepEqual(names(await look()), ['other', 'third']);
  used.other = [79, 10];
  assert.deepEqual(names(await look()), ['third', 'other']);
  used.other = [80, 10];
  assert.deepEqual(names(await look()), ['third']);
  used.other = [10, 10];
  assert.deepEqual(names(await look()), ['other', 'third']);
  // The login itself has ended, or the service refuses to renew it.
  const now = Date.now();
  pc.signIn(CLAUDE, 'other', ids.other, { refreshTokenExpiresAt: now - MINUTE });
  assert.deepEqual(names(await look()), ['third']);
  pc.signIn(CLAUDE, 'other', ids.other);
  assert.deepEqual(names(await look()), ['other', 'third']);
  pc.signIn(CLAUDE, 'other', ids.other, { expiresAt: now - MINUTE, refreshToken: 'r' });
  pc.answers['claude renewal'] = () => [400, { error: 'invalid_grant' }];
  assert.deepEqual(names(await look()), ['third']);
  rmSync(pc.files(pc.folder(ids.other)).credentials);
  assert.deepEqual(names(await look()), ['third']);
});

test('old numbers of another account count until its limit refills, and none at all is said', async (t) => {
  const time = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
  const [past, next] = [time(1), time(5)];
  const windows = ([used, resets_at], [weekly, until]) => [
    {
      five_hour: { utilization: used, resets_at },
      seven_day: { utilization: weekly, resets_at: until },
    },
  ];
  const used = {
    main: [95, 10],
    open: windows([20, next], [10, next]),
    // Full by its last numbers, and not refilled since.
    full: windows([20, next], [100, next]),
    refilled: windows([100, past], [40, next]),
    empty: windows([0, null], [100, past]),
    unread: [500, {}],
    third: [95, 10],
  };
  const { pc, ids, look } = await accounts(t, used);
  const { rows } = await look();
  const checkedAt = (name) => rows.find((row) => row.id === ids[name]).checkedAt;
  for (const name of ['open', 'full', 'refilled', 'empty', 'third']) used[name] = [500, {}];
  pc.advance(3 * HOUR);
  const { low } = await look();
  assert.deepEqual(low.others, [
    { name: 'empty', checkedAt: checkedAt('empty') },
    { name: 'unread' },
    // Its five hours have passed.
    { name: 'third', checkedAt: checkedAt('third'), usedPercent: 10 },
    { name: 'open', checkedAt: checkedAt('open'), usedPercent: 20 },
    { name: 'refilled', checkedAt: checkedAt('refilled'), usedPercent: 40 },
  ]);
});

test('with auto switch on it speaks only when auto switch cannot help', async (t) => {
  const used = { main: [95, 10], other: [20, 10], third: [85, 10] };
  const { pc, look, settings } = await accounts(t, used);
  const on = (threshold) => settings({ autoSwitch: true, threshold });
  assert.ok((await look()).low);
  // It will switch by itself, now or at its own threshold.
  on(90);
  assert.equal((await look()).low, undefined);
  used.other = [85, 10];
  on(99);
  assert.equal((await look()).low, undefined);
  // Nowhere to go.
  on(90);
  assert.deepEqual((await look()).low.others, []);
  // 75 % is too much for auto switch at 80, and still room for a person who asks for it.
  used.other = [75, 10];
  on(80);
  assert.deepEqual(names(await look()), ['other']);

  // Its last try failed, for another service and then for this one.
  used.other = [20, 10];
  const fails = async (provider) => {
    settings({ autoSwitch: false, threshold: 90 });
    await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
    await until(
      async () => (await pc.usage()).autoSwitch.failure?.provider === provider,
      'a failure',
    );
    on(99);
    return (await look()).low;
  };
  pc.signIn(CODEX, 'one');
  pc.signIn(CODEX, 'two', await pc.add(CODEX, 'Two'));
  const usual = pc.answers['codex usage'];
  pc.answers['codex usage'] = (it) =>
    it.token === 'one'
      ? [
          200,
          { rate_limit: { primary_window: { used_percent: 95, limit_window_seconds: 604800 } } },
        ]
      : usual(it);
  writeFileSync(join(pc.home, '.codex', 'config.toml'), 'cli_auth_credentials_store = "keyring"');
  // Of Claude nothing is to be switched meanwhile.
  used.main = [89.9, 10];
  await look();
  assert.equal(await fails(CODEX), undefined);
  used.main = [95, 10];
  // Codex has room again: the page would get its failure, the later one, in place of the one for Claude.
  pc.answers['codex usage'] = usual;
  assert.equal((await look()).low, undefined);
  const { config } = pc.files();
  writeFileSync(config, '{ broken');
  assert.deepEqual(
    (await fails(CLAUDE)).others.map(({ name }) => name),
    ['other'],
  );
});

/**
 * Auto switch on, with an account at 95 % and one with room for Claude and for Codex, and a switch
 * that failed for both.
 */
async function bothFailed(t) {
  const { pc, ids, low } = await accounts(t, { main: [95, 10], other: [20, 10] });
  const two = await pc.add(CODEX, 'Two');
  pc.signIn(CODEX, 'one');
  pc.signIn(CODEX, 'two', two);
  pc.answers['codex usage'] = ({ token }) => [200, codexUsage(token === 'one' ? 95 : 10)];
  const codexConfig = join(pc.home, '.codex', 'config.toml');
  writeFileSync(pc.files().config, '{ broken');
  writeFileSync(codexConfig, 'cli_auth_credentials_store = "keyring"');
  /** Has auto switch look at once. */
  const look = () => pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  const failure = async () => (await pc.usage()).autoSwitch.failure?.provider;
  const active = async (provider) => (await pc.ok('')).active[provider];
  await look();
  // The page gets the later one. Claude is looked at first, so it has failed by then.
  await until(async () => (await failure()) === CODEX, 'the failure of Codex');
  await pc.usage();
  return { pc, ids, two, codexConfig, look, failure, active, low };
}

test('a failed switch of Codex does not hide that the one of Claude failed too', async (t) => {
  const { pc, ids, look, failure, active, low } = await bothFailed(t);
  assert.deepEqual(names({ low: low() }), ['other']);
  // Claude succeeds: only its own failure goes.
  pc.signIn(CLAUDE, 'main');
  await look();
  await until(async () => (await active(CLAUDE)) === ids.other, 'the switch of Claude');
  await until(async () => (await failure()) === CODEX, 'the failure of Codex');
  assert.equal(low(), undefined);
});

test('a switch of Codex that succeeds leaves the failure of Claude', async (t) => {
  const { two, codexConfig, look, failure, active, low } = await bothFailed(t);
  rmSync(codexConfig);
  await look();
  await until(async () => (await active(CODEX)) === two, 'the switch of Codex');
  await until(async () => (await failure()) !== CODEX, 'the end of the failure of Codex');
  assert.equal(await failure(), CLAUDE);
  assert.deepEqual(names({ low: low() }), ['other']);
});

test('a folder that cannot be written is no error', async (t) => {
  const { file, look } = await accounts(t, { main: [95, 10] });
  const folder = join(file, '..');
  writeFileSync(folder, 'a file in the place of the folder');
  assert.equal((await look()).low, undefined);
  rmSync(folder);
  assert.ok((await look()).low);
});

/** Two accounts at 99 %, on an engine that looks every tenth of a second. */
async function readings(t) {
  const { pc, file } = await accounts(t, { main: [40, 99], second: [40, 99] }, { minute: 100 });
  const sign = join(file, '..', 'prompt');
  /** The hook's sign of a prompt so many minutes ago; once the engine took it. */
  const prompt = async (minutes) => {
    mkdirSync(join(sign, '..'), { recursive: true });
    const time = new Date(Date.now() + pc.ahead() - minutes * MINUTE);
    writeFileSync(sign + '.new', '');
    utimesSync(sign + '.new', time, time);
    renameSync(sign + '.new', sign);
    await until(() => !existsSync(sign), 'a look of the engine');
  };
  return {
    pc,
    file,
    prompt,
    /** Minutes go by, with a prompt before the last of them; whom the service was asked about. */
    async after(minutes, prompts = 1) {
      const before = pc.asked.length;
      pc.advance(minutes * MINUTE);
      for (let count = 0; count < prompts; count++) await prompt(1);
      // As long as a look and its question take.
      await sleep(400);
      return pc.asked
        .slice(before)
        .map((it) => it.token)
        .sort();
    },
  };
}

test('a prompt has the account in use read, that one only, once in five minutes and only when prompted', async (t) => {
  const { pc, file, after } = await readings(t);
  assert.deepEqual(await after(60, 0), []);
  assert.deepEqual(await after(1, 5), ['main']);
  const { limits, others } = get(file);
  assert.equal(limits[0].usedPercent, 99);
  // The other one was never read since the app started.
  assert.deepEqual(others, [{ name: 'second' }]);
  assert.deepEqual(await after(1), []);
  assert.deepEqual(await after(3), []);
  assert.deepEqual(await after(1), ['main']);
  assert.deepEqual(await after(60, 0), []);
  // Read a moment ago for another reason, such as the open window.
  await pc.usage();
  assert.deepEqual(await after(4), []);
  assert.deepEqual(await after(1), ['main']);
  // 99 %, and still nothing is switched.
  assert.equal((await pc.ok('')).active[CLAUDE], 'default');
});

test('a failed reading counts, and one the service refused waits as long as it says', async (t) => {
  const { pc, after } = await readings(t);
  pc.answers['claude usage'] = () => [500, {}];
  assert.deepEqual(await after(1), ['main']);
  assert.deepEqual(await after(4), []);
  pc.answers['claude usage'] = () => [429, {}, { 'Retry-After': '1800' }];
  assert.deepEqual(await after(1), ['main']);
  for (let minutes = 6; minutes < 30; minutes += 6) assert.deepEqual(await after(6), []);
  assert.deepEqual(await after(6), ['main']);
});

test('no reading with the notice off, with auto switch on or for a prompt of long ago', async (t) => {
  const { pc, prompt, after } = await readings(t);
  notice(pc, false);
  assert.deepEqual(await after(10), []);
  notice(pc, true);
  // That prompt was seen, so turning the notice on does not bring it back.
  assert.deepEqual(await after(1, 0), []);
  await prompt(6);
  assert.deepEqual(await after(0, 0), []);
  // Auto switch reads for itself, and a prompt adds nothing to it.
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 99 });
  await after(0, 0);
  const alone = await after(10, 0);
  assert.deepEqual(alone, ['main', 'second']);
  assert.deepEqual(await after(10), alone);
});
