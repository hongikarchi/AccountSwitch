// Who is signed in and how much of the limits is used (SPEC 2.2), and which account auto switch
// picks by that (SPEC 2.3): asked of a whole engine on a scratch computer whose services and clock
// are stand-ins (helpers/accounts.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  get,
  jwt,
  put,
  until,
} from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();

const inSeconds = (ms) => Math.floor((Date.now() + ms) / 1000);
/** How often the service was asked for the use, of anybody or of one login. */
const lookups = (pc, provider, token) =>
  pc.asked.filter(
    (it) => it.what === `${provider.split('-')[0]} usage` && (!token || it.token === token),
  ).length;
/** ChatGPT's answers by the login that asks: a number is the use of the week in percent. */
const answersCodex = (pc, used) =>
  (pc.answers['codex usage'] = ({ token }) =>
    typeof used[token] === 'number' ? [200, codexUsage(used[token])] : (used[token] ?? [500, {}]));
/** Auto switch on, on a computer with two ChatGPT accounts: `one` of the terminal, and `two`. */
async function twoAccounts(t, used, more) {
  const pc = await computer(t, { minute: 100, ...more });
  pc.signIn(CODEX, 'one');
  const id = await pc.add(CODEX, 'Second');
  pc.signIn(CODEX, 'two', id);
  answersCodex(pc, used);
  return { pc, id };
}
const inUse = async (pc) => (await pc.ok('')).active[CODEX];

test('accounts show who is signed in and what is used, and tokens are never returned', async (t) => {
  const pc = await computer(t, {
    // From an earlier version: ignored, and gone once a setting is changed.
    prepare({ profiles }) {
      mkdirSync(profiles);
      put(join(profiles, 'usage-settings.json'), OLD_SETTINGS);
    },
  });
  const id = await pc.add(CODEX, 'Second');
  const { access_token: token } = codexLogin('two', { exp: 1 }).tokens;
  pc.signIn(CLAUDE, 'claude-a', undefined, {
    expiresAt: Date.now() + HOUR,
    refreshTokenExpiresAt: 1791066305000,
    subscriptionType: 'max',
  });
  pc.signIn(CODEX, 'one', undefined, { exp: inSeconds(HOUR), plan: 'pro' });
  pc.signIn(CODEX, 'two', id, { exp: inSeconds(HOUR), plan: 'plus' });
  pc.answers['claude usage'] = () => [
    200,
    {
      five_hour: { utilization: 12, resets_at: '2026-09-29T05:00:00Z' },
      seven_day: { utilization: 40, resets_at: '2026-10-01T00:00:00.123456+00:00' },
      limits: [
        {
          kind: 'weekly_scoped',
          percent: 55,
          resets_at: '2026-10-02T00:00:00Z',
          scope: { model: { display_name: 'Fable' } },
        },
        { kind: 'weekly', percent: 40 },
        'unexpected',
      ],
    },
  ];
  pc.answers['codex usage'] = () => [200, codexUsage(95)];
  const { settings, rows } = await pc.usage();
  assert.deepEqual(settings, { autoSwitch: false, threshold: 85 });
  const [claude, one, two] = rows;
  const { checkedAt } = claude;
  assert.ok(Math.abs(Date.now() - Date.parse(checkedAt)) < MINUTE);
  assert.deepEqual(claude, {
    provider: CLAUDE,
    id: 'default',
    signedIn: true,
    email: 'claude-a@example.com',
    plan: 'max',
    loginEndsAt: '2026-10-03T22:25:05.000Z',
    session: { percent: 12, resetsAt: '2026-09-29T05:00:00.000Z' },
    weekly: { percent: 40, resetsAt: '2026-10-01T00:00:00.123Z' },
    models: [{ name: 'Fable', percent: 55, resetsAt: '2026-10-02T00:00:00.000Z' }],
    limitReached: false,
    state: 'ok',
    checkedAt,
  });
  // A window of Codex says how long it is; none shorter than a week leaves no session.
  assert.deepEqual(one, {
    provider: CODEX,
    id: 'default',
    signedIn: true,
    email: 'one@example.com',
    plan: 'pro',
    weekly: { percent: 95, resetsAt: '2026-10-03T22:25:05.000Z', windowSeconds: 604800 },
    limitReached: false,
    state: 'ok',
    checkedAt: one.checkedAt,
  });
  assert.deepEqual([two.id, two.email, two.plan], [id, 'two@example.com', 'plus']);
  const text = JSON.stringify(rows);
  for (const secret of ['claude-a"', token.split('.')[1].slice(0, 10), 'e30.'])
    assert.equal(text.includes(secret), false, 'tokens are never returned');
  // ChatGPT is told whose workspace is meant.
  const asked = pc.asked.filter((it) => it.what === 'codex usage');
  assert.deepEqual(
    asked.map((it) => it.headers['chatgpt-account-id']),
    ['one', 'two'],
  );

  // Each account is asked for once in three minutes; 새로고침 asks again after one.
  assert.equal(pc.asked.length, 3);
  await pc.usage();
  await pc.usage(true);
  pc.advance(2 * MINUTE);
  await pc.usage();
  assert.equal(pc.asked.length, 3);
  await pc.usage(true);
  assert.equal(pc.asked.length, 6);
  pc.advance(3 * MINUTE);
  await pc.usage();
  assert.equal(pc.asked.length, 9);

  const file = join(pc.profiles, 'usage-settings.json');
  assert.deepEqual(get(file), OLD_SETTINGS);
  const changed = { autoSwitch: false, threshold: 80 };
  assert.deepEqual(await pc.ok('/usage-settings', { threshold: 80 }), { settings: changed });
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(changed));
  for (const wrong of [{ threshold: 49 }, { threshold: 101 }, { threshold: 80.5 }, { more: 1 }])
    await pc.refused('/usage-settings', wrong, 'INVALID_INPUT', 400);
  assert.deepEqual(get(file), changed);
});
const OLD_SETTINGS = { usageLookup: false, autoSwitch: false, threshold: 85 };

test('an account that is signed out is not asked about', async (t) => {
  const pc = await computer(t);
  const { rows } = await pc.usage();
  assert.deepEqual(
    rows,
    [CLAUDE, CODEX].map((provider) => ({
      provider,
      id: 'default',
      signedIn: false,
      limitReached: false,
      state: 'signed-out',
    })),
  );
  assert.deepEqual(pc.asked, []);
});

test('an expired login is renewed before its use is looked up', async (t) => {
  const pc = await computer(t);
  const id = await pc.add(CLAUDE, 'Other');
  pc.signIn(CLAUDE, 'old', id, { expiresAt: Date.now() - 1000, refreshToken: 'r' });
  pc.answers['claude renewal'] = () => [
    200,
    { access_token: 'new', refresh_token: 'r+', expires_in: 3600 },
  ];
  assert.equal((await pc.usage()).of(CLAUDE, id).state, 'ok');
  assert.deepEqual(
    pc.asked.map((it) => [it.what, it.token]),
    [
      ['claude renewal', undefined],
      ['claude usage', 'new'],
    ],
  );
});

for (const provider of [CLAUDE, CODEX])
  test(`${provider}: a service that was asked too often is left alone as long as it says, and five minutes at least`, async (t) => {
    const inTwenty = (now) => new Date(now + 20 * MINUTE).toUTCString();
    await Promise.all(
      [
        ['1200', 20],
        [inTwenty, 20],
        ['60', 5],
        ['0', 5],
        ['soon', 5],
        [undefined, 5],
      ].map(async ([header, minutes]) => {
        const pc = await computer(t);
        const second = await pc.add(CODEX, 'Second');
        pc.signIn(provider, 'one');
        pc.signIn(CODEX, 'two', second);
        const what = provider === CLAUDE ? 'claude usage' : 'codex usage';
        const usual = pc.answers[what];
        let refusal;
        pc.answers[what] = (it) => (it.token === 'one' && refusal) || usual(it);
        const get = async (refresh) => (await pc.usage(refresh)).of(provider);
        const { checkedAt } = await get();

        pc.advance(10 * MINUTE);
        const value = typeof header === 'function' ? header(Date.now() + pc.ahead()) : header;
        refusal = [429, {}, value && { 'Retry-After': value }];
        const refused = await get();
        const told = [refused.state, refused.error, refused.checkedAt];
        // The last numbers stand, and how long to wait is the engine's own business.
        assert.deepEqual(told, ['error', 'HTTP_429', checkedAt], value);
        assert.equal('waitMs' in refused || 'fetchedAt' in refused, false, value);

        // Not even when a person presses 새로고침. Another account has its own allowance.
        const [asked, other] = [lookups(pc, provider, 'one'), lookups(pc, CODEX, 'two')];
        pc.advance((minutes - 0.5) * MINUTE);
        await get(true);
        assert.equal(lookups(pc, provider, 'one'), asked, value);
        assert.equal(lookups(pc, CODEX, 'two'), other + 1, value);
        pc.advance(0.5 * MINUTE);
        refusal = [500, {}];
        assert.equal((await get()).error, 'HTTP_500');
        assert.equal(lookups(pc, provider, 'one'), asked + 1, value);
        // Any other failure ends the wait.
        pc.advance(3 * MINUTE);
        await get();
        assert.equal(lookups(pc, provider, 'one'), asked + 2, value);
      }),
    );
  });

/** ChatGPT's answer about the use, with so many saved resets. */
const withResets = (available_count) => [
  200,
  codexUsage(10, { rate_limit_reset_credits: { available_count, applicable_available_count: 0 } }),
];
const inDays = (days) => new Date(Date.now() + days * 24 * HOUR).toISOString();
const credit = (status, expires_at) => ({ id: status, status, expires_at });
const resetsOf = async (pc, id) => (await pc.usage()).of(CODEX, id).resetCredits;
const resetLookups = (pc) => pc.asked.filter((it) => it.what === 'codex resets');

test('saved resets are told with the day each usable one ends, asked for once with each reading', async (t) => {
  const pc = await computer(t);
  const second = await pc.add(CODEX, 'Second');
  pc.signIn(CLAUDE, 'claude-a');
  pc.signIn(CODEX, 'one');
  pc.signIn(CODEX, 'two', second);
  pc.answers['codex usage'] = ({ token }) =>
    token === 'one' ? withResets(5) : [200, codexUsage(10)];
  const [first, last] = [inDays(12), inDays(30)];
  let credits = [
    credit('available', last),
    credit('available', first),
    credit('available', first.replace('Z', '000+00:00')),
    credit('available', null),
    credit('available', inDays(-1)),
    credit('redeemed', inDays(2)),
    credit('redeeming', inDays(3)),
    credit('something new', inDays(4)),
  ];
  pc.answers['codex resets'] = () => [200, { credits, available_count: 5 }];
  // The use does not wait for the date.
  const { of } = await pc.usage();
  assert.deepEqual(of(CODEX).resetCredits, { count: 5, expiresAt: [] });
  assert.equal('resetCredits' in of(CODEX, second) || 'resetCredits' in of(CLAUDE), false);
  await until(async () => (await resetsOf(pc)).expiresAt.length, 'the dates');
  assert.deepEqual(await resetsOf(pc), { count: 5, expiresAt: [first, first, last] });
  const [{ token, headers, body }, ...more] = resetLookups(pc);
  assert.deepEqual([token, headers['chatgpt-account-id'], body], ['one', 'one', undefined]);
  assert.deepEqual(more, []);

  // The last dates stand until there is another answer.
  credits = [credit('available', null)];
  pc.advance(3 * MINUTE);
  assert.deepEqual(await resetsOf(pc), { count: 5, expiresAt: [first, first, last] });
  await until(async () => !(await resetsOf(pc)).expiresAt.length, 'the answer without a date');
  assert.equal(resetLookups(pc).length, 2);
  // One was used up: a date from before may be that one's.
  credits = [credit('available', first)];
  pc.advance(3 * MINUTE);
  await until(async () => (await resetsOf(pc)).expiresAt.length, 'the date again');
  pc.answers['codex usage'] = () => withResets(2);
  pc.advance(3 * MINUTE);
  assert.deepEqual(await resetsOf(pc), { count: 2, expiresAt: [] });
});

test('without a saved reset, or not known, nothing is told and nothing more is asked', async (t) => {
  const pc = await computer(t);
  pc.signIn(CODEX, 'one');
  for (const resets of [undefined, null, {}, 'none', { available_count: '1' }]) {
    pc.answers['codex usage'] = () => [200, codexUsage(10, { rate_limit_reset_credits: resets })];
    const { state, weekly, resetCredits } = (await pc.usage()).of(CODEX);
    assert.deepEqual([state, weekly.percent, resetCredits], ['ok', 10, undefined]);
    pc.advance(3 * MINUTE);
  }
  pc.answers['codex usage'] = () => withResets(0);
  assert.equal(await resetsOf(pc), undefined);
  assert.equal(lookups(pc, CODEX), 6);
  assert.deepEqual(resetLookups(pc), []);
});

test('when the dates of the saved resets do not come, the use stands and the count too', async (t) => {
  const pc = await computer(t);
  pc.signIn(CODEX, 'one');
  pc.answers['codex usage'] = () => withResets(1);
  const good = [200, { credits: [credit('available', inDays(5))] }];
  const read = async () => {
    pc.advance(3 * MINUTE);
    const { state, error, weekly, resetCredits } = (await pc.usage()).of(CODEX);
    assert.deepEqual([state, error, weekly.percent, resetCredits.count], ['ok', undefined, 10, 1]);
  };
  const dated = () => until(async () => (await resetsOf(pc)).expiresAt.length, 'the date');
  for (const bad of [
    [500, {}],
    [200, 'not JSON'],
    [200, {}],
    [200, { credits: [credit('available', 'soon')] }],
    [200, { credits: [credit('available', 1791066305)] }],
    [200, { credits: [good[1].credits[0], 'unexpected'] }],
  ]) {
    pc.answers['codex resets'] = () => good;
    await read();
    await dated();
    pc.answers['codex resets'] = () => bad;
    await read();
    await until(async () => !(await resetsOf(pc)).expiresAt.length, 'no date');
  }

  // Asked too often: that address is left alone, and the use is read as ever.
  pc.answers['codex resets'] = () => good;
  await read();
  await dated();
  pc.answers['codex resets'] = () => [429, {}, { 'Retry-After': '600' }];
  await read();
  await until(async () => !(await resetsOf(pc)).expiresAt.length, 'the refusal');
  pc.answers['codex resets'] = () => good;
  const [asked, askedResets] = [lookups(pc, CODEX), resetLookups(pc).length];
  for (let times = 0; times < 3; times++) await read();
  assert.equal(lookups(pc, CODEX), asked + 3);
  assert.equal(resetLookups(pc).length, askedResets);
  assert.deepEqual(await resetsOf(pc), { count: 1, expiresAt: [] });
  await read();
  await dated();
  assert.equal(resetLookups(pc).length, askedResets + 1);
});

test('a slow answer about the saved resets delays nobody, and is not for whoever signed in meanwhile', async (t) => {
  const pc = await computer(t);
  const second = await pc.add(CODEX, 'Second');
  pc.signIn(CODEX, 'one');
  pc.signIn(CODEX, 'two', second);
  pc.answers['codex usage'] = () => withResets(1);
  const { promise: hold, resolve: release } = Promise.withResolvers();
  pc.answers['codex resets'] = async ({ token }) => {
    if (token === 'one') await hold;
    if (token === 'three') return [500, {}];
    return [200, { credits: [credit('available', inDays(token === 'one' ? 1 : 9))] }];
  };
  const { rows } = await pc.usage();
  assert.deepEqual(
    rows.filter((row) => row.provider === CODEX).map((row) => [row.state, row.resetCredits]),
    [
      ['ok', { count: 1, expiresAt: [] }],
      ['ok', { count: 1, expiresAt: [] }],
    ],
  );
  await until(
    async () => (await resetsOf(pc, second)).expiresAt.length,
    'the date of the other account',
  );
  pc.signIn(CODEX, 'three');
  assert.deepEqual(await resetsOf(pc), { count: 1, expiresAt: [] });
  release();
  // Long enough for the late answer to have come.
  await sleep(500);
  assert.deepEqual(await resetsOf(pc), { count: 1, expiresAt: [] });
});

test('numbers from before the clock was put back are read anew', async (t) => {
  const pc = await computer(t);
  pc.signIn(CLAUDE, 'one');
  await pc.usage();
  pc.advance(-9 * HOUR);
  await pc.usage();
  assert.equal(lookups(pc, CLAUDE), 2);
});

test('use is told of whoever is signed in now, never with the numbers of the one before', async (t) => {
  const pc = await computer(t);
  // Each login has numbers of its own; `hold` keeps the answer to the first one back.
  const used = { 'claude-a': 11, 'claude-b': 22, 'claude-c': 33 };
  const { promise: hold, resolve: release } = Promise.withResolvers();
  pc.answers['claude usage'] = async ({ token }) => {
    if (token === 'claude-a') await hold;
    return [200, claudeUsage(used[token], 0)];
  };
  const signIn = (who, token, more) => {
    const { credentials, config } = pc.files();
    put(credentials, { claudeAiOauth: { accessToken: token, ...more } });
    put(config, { oauthAccount: { emailAddress: `${who}@example.com` } });
  };
  const get = async () => {
    const { email, session } = (await pc.usage()).of(CLAUDE);
    return [email, session?.percent];
  };
  signIn('a', 'claude-a');
  const early = get();
  await until(() => lookups(pc, CLAUDE), 'the first question');
  signIn('b', 'claude-b');
  assert.deepEqual(await get(), ['b@example.com', 22]);
  release();
  assert.deepEqual(await early, ['b@example.com', 22]);
  // What came late did not replace the numbers, and those are not asked for again.
  assert.deepEqual(await get(), ['b@example.com', 22]);
  assert.equal(lookups(pc, CLAUDE), 2);

  // The same person's new login keeps the numbers; another person's does not.
  signIn('b', 'claude-c');
  assert.deepEqual(await get(), ['b@example.com', 22]);
  assert.equal(lookups(pc, CLAUDE), 2);
  signIn('c', 'claude-c');
  assert.deepEqual(await get(), ['c@example.com', 33]);

  // Signed in while the login of the one before was being renewed.
  signIn('a', 'claude-a', { expiresAt: 1, refreshToken: 'r' });
  pc.answers['claude renewal'] = () => {
    signIn('b', 'claude-b');
    return [503, {}];
  };
  assert.deepEqual(await get(), ['b@example.com', 22]);
});

test('a mail address that cannot be read for a moment is not somebody else', async (t) => {
  const pc = await computer(t);
  const expiresAt = Date.now() + 12 * HOUR;
  const { config } = pc.files();
  const readable = () => pc.signIn(CLAUDE, 'a', undefined, { expiresAt, refreshToken: 'r' });
  const get = async () => {
    const { email, session, state } = (await pc.usage()).of(CLAUDE);
    return [email, session?.percent, state];
  };
  readable();
  assert.deepEqual(await get(), ['a@example.com', 12, 'ok']);
  writeFileSync(config, '');
  assert.deepEqual(await get(), [undefined, 12, 'ok']);
  readable();
  assert.deepEqual(await get(), ['a@example.com', 12, 'ok']);

  // The same while the login is being renewed, a day later.
  pc.advance(24 * HOUR);
  pc.answers['claude renewal'] = () => {
    writeFileSync(config, '');
    return [503, {}];
  };
  assert.deepEqual(await get(), ['a@example.com', 12, 'token-expired']);
  assert.equal(lookups(pc, CLAUDE), 1);
});

test('auto switch moves to the account with the most room, and only while it is on', async (t) => {
  const { pc, id } = await twoAccounts(t, { one: 95, two: 30, three: 20 });
  const third = await pc.add(CODEX, 'Third');
  pc.signIn(CODEX, 'three', third);
  pc.signIn(CLAUDE, 'only');
  pc.answers['claude usage'] = () => [200, claudeUsage(99, 99)];
  assert.equal((await pc.usage()).autoSwitch.last, undefined);
  await pc.checked();
  assert.equal(await inUse(pc), 'default');
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  await until(async () => (await inUse(pc)) === third, 'a switch');
  assert.equal(pc.login(CODEX), 'three');
  const { autoSwitch } = await pc.usage();
  const { at, ...last } = autoSwitch.last;
  assert.deepEqual(last, { provider: CODEX, from: 'default', to: third });
  assert.ok(Math.abs(Date.now() - Date.parse(at)) < MINUTE);
  assert.equal(autoSwitch.failure, undefined);
  // Of Claude there is no other account; and one with 30 % is no reason to leave one with 20 %.
  await pc.checked();
  assert.deepEqual((await pc.ok('')).active, { [CLAUDE]: 'default', [CODEX]: third });
  assert.notEqual(id, third);
});

for (const [what, two, minutes, switches] of [
  ['within 10 points of the threshold', 85, 0, false],
  ['at exactly 10 points', 80, 0, false],
  ['more than 10 points below the threshold', 79.9, 0, true],
  ['not read for 9 minutes', undefined, 9, true],
  ['not read for 10 minutes', undefined, 10, false],
  ['of which nothing was ever read', undefined, 0, false],
])
  test(`auto switch and an account ${what}: ${switches ? 'moves' : 'stays'}`, async (t) => {
    const used = { one: 95, two: two ?? 10 };
    const { pc, id } = await twoAccounts(t, used);
    if (two === undefined) {
      // Read once, at 10 %, or never. Its next reading fails.
      if (minutes) await pc.usage();
      delete used.two;
      pc.advance(minutes * MINUTE);
    }
    await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
    if (switches) await until(async () => (await inUse(pc)) === id, 'a switch');
    await pc.checked();
    assert.equal(await inUse(pc), switches ? id : 'default');
  });

test('auto switch never moves to a login the service refused', async (t) => {
  const { pc, id } = await twoAccounts(t, { one: 95, two: 10 });
  await pc.usage();
  // The second login (10 %) expires and cannot be renewed: it keeps its last numbers.
  put(pc.files(pc.folder(id)).auth, {
    tokens: {
      access_token: jwt({ exp: inSeconds(-MINUTE) }),
      account_id: 'two',
      id_token: jwt({ email: 'two@example.com' }),
      refresh_token: 'r',
    },
  });
  pc.answers['codex renewal'] = () => [400, { error: 'invalid_grant' }];
  pc.advance(4 * MINUTE);
  const two = (await pc.usage()).of(CODEX, id);
  assert.deepEqual(
    [two.state, two.error, two.weekly.percent],
    ['token-expired', 'LOGIN_EXPIRED', 10],
  );
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  await pc.checked();
  assert.equal(await inUse(pc), 'default');
});

test('a removed default login is neither listed nor chosen by auto switch', async (t) => {
  const { pc, id } = await twoAccounts(t, { one: 10, two: 95 });
  await pc.select(CODEX, id);
  pc.cli({ status: { signedIn: false } });
  await pc.ok('/remove', { provider: CODEX, id: 'default', deleteLocalData: true });
  const { rows } = await pc.usage();
  assert.deepEqual(
    rows.filter((row) => row.provider === CODEX).map((row) => row.id),
    [id],
  );
  // The account in use is at the limit and no other is left: it stays.
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  await pc.checked();
  assert.equal(await inUse(pc), id);
});
