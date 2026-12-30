// Renewing an expired login (SPEC 2.3): one refresh token is sent once, and what comes back is the
// only login that still works. Asked of a whole engine on a scratch computer with invented logins and
// stand-ins for the services (helpers/accounts.mjs). quit-during-refresh.test.mjs quits meanwhile.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLAUDE,
  CODEX,
  codexLogin,
  computer,
  get,
  HOUR,
  jwt,
  MINUTE,
  put,
  until,
} from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);
const windows = process.platform === 'win32';
const RENEWAL = { [CLAUDE]: 'claude renewal', [CODEX]: 'codex renewal' };

/** Signs an account in with a login that has ended, whose refresh token is this one. */
function expired(pc, provider, refresh, id, who = refresh) {
  if (provider === CODEX) {
    const { auth } = pc.files(id && pc.folder(id));
    return put(auth, codexLogin(who, { exp: Math.floor(Date.now() / 1000) - 10, refresh }));
  }
  const accessToken = `old-${refresh}`;
  pc.signIn(CLAUDE, who, id, { accessToken, refreshToken: refresh, expiresAt: Date.now() - 1 });
}
/** The refresh token of a saved login, wherever it is. */
const refreshOf = (login) => login?.claudeAiOauth?.refreshToken ?? login?.tokens?.refresh_token;
const saved = (pc, provider, id) => {
  const place = id && pc.folder(id);
  const { credentials, auth } = pc.files(place);
  return refreshOf(get(provider === CODEX ? auth : credentials));
};
const rescued = (pc) => {
  const found = pc.names().filter((name) => name.startsWith('refresh-rescue-'));
  return found.map((name) => get(join(pc.profiles, name)));
};
/** The refresh tokens that the services got, in order. */
const sent = (pc) =>
  pc.asked.filter(({ what }) => what.endsWith('renewal')).map(({ body }) => body.refresh_token);
/** Both services give for a token the next one: r1 → r1+. */
const renews = (pc) => {
  // Codex's own token says when it ends.
  const access_token = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  const answer = ({ body: { refresh_token } }) => [
    200,
    { access_token, refresh_token: refresh_token + '+', expires_in: 3600 },
  ];
  for (const what of Object.values(RENEWAL)) pc.answers[what] = answer;
};

test('Claude: an expired login is renewed in its folder, other keys kept, under its locks', async (t) => {
  const pc = await computer(t);
  const p = await pc.add(CLAUDE, 'P');
  const folder = pc.folder(p);
  const { credentials } = pc.files(folder);
  const login = { accessToken: 'old', refreshToken: 'r1', subscriptionType: 'max' };
  put(credentials, {
    claudeAiOauth: { ...login, expiresAt: Date.now() - 1 },
    mcpOAuth: { server: 'keep' },
  });
  const locks = [
    join(folder, '.oauth_refresh.lock'),
    folder + '.lock',
    join(folder, '.claude.json.lock'),
  ];
  let locked;
  pc.answers['claude renewal'] = () => {
    locked = locks.map(existsSync);
    const scope = 'user:inference user:profile';
    return [200, { access_token: 'new', refresh_token: 'r2', expires_in: 7200, scope }];
  };
  const before = Date.now();
  assert.equal((await pc.usage()).of(CLAUDE, p).state, 'ok');
  const after = Date.now();

  assert.deepEqual(
    pc.asked.map(({ what, token, body }) => [what, token, body]),
    [
      [
        'claude renewal',
        undefined,
        {
          grant_type: 'refresh_token',
          refresh_token: 'r1',
          client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
        },
      ],
      ['claude usage', 'new', undefined],
    ],
  );
  assert.equal(pc.asked[0].headers['content-type'], 'application/json');
  // The credential locks, not the settings one, were held during the request; all released after.
  assert.deepEqual(locked, [true, true, false]);
  assert.deepEqual(locks.map(existsSync), [false, false, false]);
  const { claudeAiOauth, ...others } = get(credentials);
  const { expiresAt, ...renewed } = claudeAiOauth;
  assert.ok(expiresAt >= before + 2 * HOUR && expiresAt <= after + 2 * HOUR);
  assert.deepEqual(renewed, {
    ...login,
    accessToken: 'new',
    refreshToken: 'r2',
    scopes: ['user:inference', 'user:profile'],
  });
  assert.deepEqual(others, { mcpOAuth: { server: 'keep' } });
  // Still valid: nothing is sent.
  pc.advance(HOUR);
  await pc.usage(true);
  assert.deepEqual(sent(pc), ['r1']);
});

test('Codex: auth.json gets the new tokens and the refresh time; the account stays', async (t) => {
  const pc = await computer(t);
  const q = await pc.add(CODEX, 'Q');
  const { auth } = pc.files(pc.folder(q));
  const ends = (seconds) => jwt({ exp: Math.floor(Date.now() / 1000) + seconds });
  put(auth, {
    OPENAI_API_KEY: null,
    tokens: {
      access_token: ends(-10),
      refresh_token: 'c1',
      id_token: 'id-old',
      account_id: 'acct-q',
    },
    last_refresh: '2026-09-01T00:00:00Z',
  });
  const access_token = ends(3600);
  pc.answers['codex renewal'] = () => [
    200,
    { access_token, refresh_token: 'c2', id_token: 'id-new' },
  ];
  const before = Date.now();
  assert.equal((await pc.usage()).of(CODEX, q).state, 'ok');
  assert.deepEqual(pc.asked[0].body, {
    client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
    grant_type: 'refresh_token',
    refresh_token: 'c1',
  });
  assert.equal(pc.asked[1].token, access_token);
  const { last_refresh, ...rest } = get(auth);
  assert.deepEqual(rest, {
    OPENAI_API_KEY: null,
    tokens: { access_token, refresh_token: 'c2', id_token: 'id-new', account_id: 'acct-q' },
  });
  assert.equal(new Date(last_refresh).toISOString(), last_refresh);
  assert.ok(Date.parse(last_refresh) >= before && Date.parse(last_refresh) <= Date.now());
});

test('the login in use: of Claude it is renewed too, of Codex it is left to Codex', async (t) => {
  const pc = await computer(t);
  renews(pc);
  expired(pc, CLAUDE, 'r1');
  expired(pc, CODEX, 'c1');
  const { of } = await pc.usage();
  assert.deepEqual([of(CLAUDE).state, of(CODEX).state], ['ok', 'token-expired']);
  assert.equal(of(CODEX).error, undefined);
  assert.deepEqual(sent(pc), ['r1']);
  assert.equal(saved(pc, CLAUDE), 'r1+');
  assert.equal(saved(pc, CODEX), 'c1');
});

// How a renewal goes wrong, by the refresh token that is asked about: is only signing in again of use?
const REFUSALS = {
  grant400: [400, { error: 'invalid_grant' }, true],
  grant401: [401, { error: 'INVALID_GRANT: gone' }, true],
  grant403: [403, { error: 'invalid_grant' }, true],
  reused: [400, { error: { code: 'refresh_token_reused' } }, true],
  ended: [401, { error: { code: 'refresh_token_expired', message: 'x' } }, true],
  client: [400, { error: 'invalid_client' }, false],
  other: [404, { error: 'invalid_grant' }, false],
  server: [500, { error: 'server_error' }, false],
  often: [429, {}, false],
  page: [400, '<html>invalid_grant</html>', false],
  nothing: [200, {}, false],
  text: [200, 'invalid_grant', false],
  list: [200, '["access_token"]', false],
};

test('a refused or failed renewal changes nothing, and is not tried again at once', async (t) => {
  const pc = await computer(t);
  for (const what of Object.values(RENEWAL))
    pc.answers[what] = ({ body }) => REFUSALS[body.refresh_token.split('-')[1]];
  const accounts = [];
  for (const provider of [CLAUDE, CODEX])
    for (const name of Object.keys(REFUSALS)) {
      const id = await pc.add(provider, name);
      expired(pc, provider, `${provider}-${name}`.replace('-cli', ''), id);
      const { credentials, auth } = pc.files(pc.folder(id));
      const file = provider === CODEX ? auth : credentials;
      accounts.push({ provider, id, name, file, text: readFileSync(file, 'utf8') });
    }
  // A login without a refresh token has ended for good, and nobody is asked.
  const none = await pc.add(CLAUDE, 'none');
  pc.signIn(CLAUDE, 'none', none, { expiresAt: 1 });

  const look = async () => {
    const { of } = await pc.usage(true);
    for (const { provider, id, name, file, text } of accounts) {
      const { state, error, signedIn } = of(provider, id);
      const expected = REFUSALS[name][2] ? 'LOGIN_EXPIRED' : undefined;
      assert.deepEqual([state, error, signedIn], ['token-expired', expected, true], name);
      assert.equal(readFileSync(file, 'utf8'), text, name);
    }
    assert.equal(of(CLAUDE, none).error, 'LOGIN_EXPIRED');
    const asked = sent(pc).map((token) => token.split('-')[1]);
    pc.asked.length = 0;
    return asked;
  };
  const all = Object.keys(REFUSALS);
  assert.deepEqual(await look(), [...all, ...all]);
  assert.deepEqual(await look(), []);
  // What may have been an outage is tried again after a quarter of an hour, a refused one after an hour.
  pc.advance(14 * MINUTE);
  assert.deepEqual(await look(), []);
  pc.advance(2 * MINUTE);
  const passing = all.filter((name) => !REFUSALS[name][2]);
  assert.deepEqual(await look(), [...passing, ...passing]);
  pc.advance(45 * MINUTE);
  assert.deepEqual(await look(), [...all, ...all]);
  assert.deepEqual(rescued(pc), []);
});

test('macOS: the renewed login goes back into the keychain item; a failed save is kept aside', async (t) => {
  const pc = await computer(t, { logins: 'keychain' });
  const p = await pc.add(CLAUDE, 'P');
  const folder = pc.folder(p);
  renews(pc);
  expired(pc, CLAUDE, 'r1', p);
  await pc.usage();
  assert.equal(refreshOf(pc.getItem(folder)), 'r1+');
  assert.equal(existsSync(pc.files(folder).credentials), false);

  // The provider already rotated the token when the save fails: the new login must survive.
  expired(pc, CLAUDE, 'r2', p);
  pc.advance(4 * MINUTE);
  pc.keychainFails('changes', folder);
  assert.equal((await pc.usage()).of(CLAUDE, p).state, 'token-expired');
  assert.equal(refreshOf(pc.getItem(folder)), 'r2');
  const [{ folder: place, login }] = rescued(pc);
  assert.equal(place, folder);
  assert.equal(refreshOf(login), 'r2+');
});

test('a switch waits for a renewal of the same service, so the renewed login is what moves', async (t) => {
  const pc = await computer(t);
  pc.signIn(CODEX, 'mine');
  const q = await pc.add(CODEX, 'Q');
  expired(pc, CODEX, 'q1', q);
  const { promise, resolve } = Promise.withResolvers();
  pc.answers['codex renewal'] = async () => {
    await promise;
    return [200, { access_token: 'q', refresh_token: 'q2' }];
  };
  const order = [];
  const looking = pc.usage().then(() => order.push('renewal'));
  await until(() => sent(pc).length);
  const switching = pc.select(CODEX, q).then(() => order.push('switch'));
  // The other service has its own turn.
  const p = await pc.add(CLAUDE, 'P');
  pc.signIn(CLAUDE, 'p', p);
  await pc.select(CLAUDE, p);
  assert.deepEqual(order, []);
  assert.equal(pc.login(CODEX), 'mine');
  resolve();
  await Promise.all([looking, switching]);
  assert.equal(saved(pc, CODEX), 'q2');
  assert.deepEqual(sent(pc), ['q1']);
});

test('an answer missing fields still keeps the new refresh token (the old one no longer works)', async (t) => {
  const pc = await computer(t);
  const p = await pc.add(CLAUDE, 'P');
  const q = await pc.add(CODEX, 'Q');
  expired(pc, CLAUDE, 'r1', p);
  expired(pc, CODEX, 'c1', q);
  const old = get(pc.files(pc.folder(q)).auth).tokens;
  for (const what of Object.values(RENEWAL))
    pc.answers[what] = () => [200, { refresh_token: 'rotated', expires_in: 'soon', scope: null }];
  const before = Date.now();
  await pc.usage();
  const { claudeAiOauth } = get(pc.files(pc.folder(p)).credentials);
  assert.equal(claudeAiOauth.refreshToken, 'rotated');
  assert.equal(claudeAiOauth.accessToken, 'old-r1');
  // An hour, when the service does not say how long.
  assert.ok(
    claudeAiOauth.expiresAt - before >= HOUR && claudeAiOauth.expiresAt - before < 2 * HOUR,
  );
  assert.equal('scopes' in claudeAiOauth, false);
  assert.deepEqual(get(pc.files(pc.folder(q)).auth).tokens, { ...old, refresh_token: 'rotated' });
});

test('once the app is quitting no further renewal is sent, so quitting cuts none off', async (t) => {
  const pc = await computer(t);
  renews(pc);
  const ids = [await pc.add(CLAUDE, 'first'), await pc.add(CLAUDE, 'second')];
  expired(pc, CLAUDE, 'r1', ids[0]);
  expired(pc, CLAUDE, 'r2', ids[1]);
  const { promise, resolve } = Promise.withResolvers();
  const answer = pc.answers['claude renewal'];
  pc.answers['claude renewal'] = async (question) => {
    await promise;
    return answer(question);
  };
  // One question of the page renews one account after the other.
  const looking = pc.usage().catch(() => {});
  await until(() => sent(pc).length);
  const closing = pc.app.close();
  // It must have seen that its input ended before the first answer comes.
  await new Promise((done) => setTimeout(done, 500));
  resolve();
  await Promise.all([looking, closing]);
  assert.deepEqual(sent(pc), ['r1']);
  assert.deepEqual(
    ids.map((id) => saved(pc, CLAUDE, id)),
    ['r1+', 'r2'],
  );
  assert.deepEqual(rescued(pc), []);
});

test(
  'Windows: a renewed login is saved when its file is held for a moment only',
  { skip: !windows && 'Windows refuses it' },
  async (t) => {
    const pc = await computer(t);
    renews(pc);
    for (const [provider, refresh] of [
      [CLAUDE, 'r1'],
      [CODEX, 'c1'],
    ]) {
      const id = await pc.add(provider, 'P');
      expired(pc, provider, refresh, id);
      const { credentials, auth } = pc.files(pc.folder(id));
      const release = pc.hold(provider === CODEX ? auth : credentials);
      const looking = pc.usage();
      await until(() => sent(pc).includes(refresh));
      await new Promise((done) => setTimeout(done, 300));
      release();
      await looking;
      assert.equal(saved(pc, provider, id), refresh + '+');
      assert.equal(pc.names(pc.folder(id)).length, provider === CODEX ? 1 : 2);
    }
    assert.deepEqual(rescued(pc), []);
  },
);

test('a renewed login whose file stays held is kept aside, after a second of tries at most', async (t) => {
  const pc = await computer(t);
  renews(pc);
  for (const [refresh, holds] of [
    ['r1', (file) => pc.hold(file)],
    ['r2', (file) => (pc.plan({ refused: [file] }), () => pc.plan())],
  ]) {
    const id = await pc.add(CLAUDE, refresh);
    expired(pc, CLAUDE, refresh, id);
    const release = holds(pc.files(pc.folder(id)).credentials);
    const { state, error } = (await pc.usage()).of(CLAUDE, id);
    release();
    assert.deepEqual([state, error], ['token-expired', undefined]);
    assert.equal(saved(pc, CLAUDE, id), refresh);
    const [{ folder, login }] = rescued(pc).filter((it) => it.folder === pc.folder(id));
    assert.equal(folder, pc.folder(id));
    assert.equal(refreshOf(login), refresh + '+');
    assert.deepEqual(pc.names(pc.folder(id)), ['.claude.json', '.credentials.json']);
  }
  assert.equal(rescued(pc).length, 2);
  // Every 50 ms, and only on Windows, where a virus scanner can hold a file for a moment. Counted, as
  // the time it takes depends on how busy the computer is.
  assert.equal(pc.triedHeld(), process.platform === 'win32' ? 21 : 1);
});

test('a switch that cannot be saved is undone, so no refresh token is sent twice', async (t) => {
  const pc = await computer(t);
  renews(pc);
  expired(pc, CLAUDE, 'mine');
  const p = await pc.add(CLAUDE, 'P');
  expired(pc, CLAUDE, 'p', p);
  // profiles.json cannot be replaced, as while a virus scanner on Windows holds it.
  pc.plan({ refused: [join(pc.profiles, 'profiles.json')] });
  assert.equal((await pc.api('/select', { provider: CLAUDE, id: p }))[0], 500);
  assert.equal((await pc.ok('')).active[CLAUDE], 'default');

  // Later both logins are renewed, the one in use and P's in its folder.
  await pc.usage();
  assert.deepEqual(sent(pc), ['mine', 'p']);

  // Once it can be saved again, the same switch works.
  pc.plan();
  await pc.select(CLAUDE, p);
  assert.equal(saved(pc, CLAUDE), 'p+');
  assert.equal(saved(pc, CLAUDE, 'default-claude-cli'), 'mine+');
});

// Nothing can keep the login of a program that is cut off between its question and its saving: the
// service has taken the old refresh token back. Only that account signs in again.
for (const [provider, when] of [
  [CLAUDE, 'before the answer'],
  [CODEX, 'before the answer'],
  [CLAUDE, 'before the saving'],
])
  test(`${provider}: an engine that is cut off ${when} of a renewal costs that login only`, async (t) => {
    const pc = await computer(t);
    renews(pc);
    const [p, q] = [await pc.add(provider, 'P'), await pc.add(provider, 'Q')];
    expired(pc, provider, 'p1', p);
    expired(pc, provider, 'q1', q);
    const what = RENEWAL[provider];
    const answer = pc.answers[what];
    if (when === 'before the saving') {
      pc.plan({ end: 0 });
      await assert.rejects(pc.usage());
      pc.plan();
    } else {
      const { promise, resolve } = Promise.withResolvers();
      pc.answers[what] = () => (resolve(), new Promise(() => {}));
      const looking = assert.rejects(pc.usage());
      await promise;
      await pc.app.close([], 'SIGKILL').catch(() => {});
      await looking;
    }
    // The service knows a token once, as the real ones do.
    pc.answers[what] = (question) =>
      question.body.refresh_token === 'p1' ? [400, { error: 'invalid_grant' }] : answer(question);
    await pc.startLater();
    const { of } = await pc.usage();
    assert.deepEqual([of(provider, p).error, of(provider, q).state], ['LOGIN_EXPIRED', 'ok']);
    assert.deepEqual(sent(pc), ['p1', 'p1', 'q1']);
    assert.deepEqual([saved(pc, provider, p), saved(pc, provider, q)], ['p1', 'q1+']);
    assert.deepEqual(rescued(pc), []);
  });
