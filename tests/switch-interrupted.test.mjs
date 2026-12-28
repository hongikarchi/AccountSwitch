// A switch that fails or stops halfway (SPEC 2.1): both logins must still be there, whole. Asked of a
// whole engine on a scratch computer with invented logins (helpers/accounts.mjs).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CLAUDE, CODEX, computer } from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

/** An account P beside the login of the terminal, with the token `mine`. */
async function fixture(t, { provider = CLAUDE, ...options } = {}) {
  const pc = await computer(t, options);
  if (options.logins === 'keychain') pc.cli({ status: { signedIn: true } });
  pc.signIn(provider, 'mine');
  const id = await pc.add(provider, 'P');
  pc.signIn(provider, 'p', id);
  const select = (account) => pc.select(provider, account);
  const fails = (account) => pc.api('/select', { provider, id: account });
  const selected = async () => (await pc.ok('')).active[provider];
  return { pc, id, select, fails, selected };
}

/**
 * `interrupt` stops or fails a switch to P in some way; then each account must have its own whole
 * login, whichever is chosen first. Before it P was used once, so that the folder of the terminal's
 * own login holds an older one.
 */
async function checked({ pc, id, select, selected }, provider, round, interrupt) {
  await select(id);
  await select('default');
  pc.signIn(provider, 'mine', undefined, { accessToken: `mine-${round}` });
  if (provider === CODEX) pc.signIn(provider, `mine-${round}`, undefined, { workspace: 'mine' });
  await interrupt();
  const [mine, p] =
    provider === CODEX
      ? [`mine-${round}`, 'p']
      : [
          [`mine-${round}`, 'mine'],
          ['p', 'p'],
        ];
  for (const account of (await selected()) === id ? ['default', id] : [id, 'default']) {
    await select(account);
    const expected = account === id ? p : mine;
    assert.deepEqual(pc.login(provider), expected, `round ${round}, ${account}`);
  }
}

// These two take the longest: what does not depend on each other runs at the same time.
const atOnce = (cases, work) => Promise.all(cases.map((it) => work(...it)));

test('wherever the engine ends during a switch, neither login is lost', (t) =>
  atOnce(
    [
      [CLAUDE, 5], // Two into the owner's folder, the choice, two for the terminal.
      [CODEX, 3],
    ],
    async (provider, writes) => {
      const made = await fixture(t, { provider });
      const { pc, id, select } = made;
      for (let end = 0; end <= writes; end++)
        await checked(made, provider, end, async () => {
          pc.plan({ end });
          if (end < writes) await assert.rejects(select(id));
          else await select(id);
          assert.equal(pc.planned().length, Math.min(end + 1, writes));
          pc.plan();
          await pc.startLater();
        });
    },
  ));

// Every set of failed writes there can be: a file held by another program, and one that is held only
// when the login is put back. The engine goes on, or is started again and knows what is saved.
test('whichever writes of a switch fail, neither login is lost', (t) =>
  atOnce([[false], [true]], async (again) => {
    const made = await fixture(t);
    const { pc, id, select, fails } = made;
    const sets = [[]];
    let rounds = 0;
    for (const refused of sets)
      await checked(made, CLAUDE, rounds++, async () => {
        pc.plan({ refused });
        if (refused.length) assert.ok((await fails(id))[0] >= 400);
        else await select(id);
        const tried = pc.planned().length;
        for (let next = (refused.at(-1) ?? -1) + 1; next < tried; next++)
          sets.push([...refused, next]);
        pc.plan();
        if (again) await pc.restart();
      });
    assert.ok(rounds >= 9, `only ${rounds} rounds`);
  }));

for (const held of ['credentials', 'config'])
  test(`a login that cannot be installed while its ${held} are held: the choice is the old one again`, async (t) => {
    const { pc, id, select, selected } = await fixture(t);
    const release = pc.hold(pc.files()[held]);
    await pc.refused('/select', { provider: CLAUDE, id }, 'DEFAULT_LOGIN_LOCKED');
    assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
    assert.deepEqual(pc.login(CLAUDE, id), ['p', 'p']);
    assert.equal(await selected(), 'default');
    await pc.restart();
    assert.equal(await selected(), 'default');
    release();
    await select(id);
    assert.deepEqual(pc.login(CLAUDE), ['p', 'p']);
    await pc.restart();
    assert.equal(await selected(), id);
  });

// macOS with a stand-in keychain, of which the terminal's item goes wrong.
const UNAVAILABLE = 'KEYCHAIN_UNAVAILABLE';

test('macOS: a keychain write that timed out but was done is put back, and so is the choice', async (t) => {
  const { pc, id, selected } = await fixture(t, { logins: 'keychain' });
  pc.keychainFails('after');
  await pc.refused('/select', { provider: CLAUDE, id }, UNAVAILABLE);
  assert.equal(pc.keychainFailed(), 1);
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
  assert.equal(await selected(), 'default');
});

test('macOS: the keychain refuses the new login and the old one again: the choice is the old one', async (t) => {
  const { pc, id, select, selected } = await fixture(t, { logins: 'keychain' });
  pc.keychainFails('changes');
  await pc.refused('/select', { provider: CLAUDE, id }, UNAVAILABLE);
  assert.equal(pc.keychainFailed(), 2);
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
  assert.equal(await selected(), 'default');
  await pc.restart();
  assert.equal(await selected(), 'default');
  pc.keychainFails(undefined);
  await select(id);
  assert.deepEqual(pc.login(CLAUDE), ['p', 'p']);
});

test('macOS: a keychain that then cannot be read either: the first failure is told, both logins are there', async (t) => {
  const { pc, id, select } = await fixture(t, { logins: 'keychain' });
  pc.keychainFails('all');
  await pc.refused('/select', { provider: CLAUDE, id }, UNAVAILABLE);
  pc.keychainFails(undefined);
  // What the terminal holds could not be known, so the new choice stays.
  for (const [account, expected] of [
    ['default', 'mine'],
    [id, 'p'],
  ]) {
    await select(account);
    assert.deepEqual(pc.login(CLAUDE), [expected, expected]);
  }
});

test('a choice that cannot be saved moves nothing, whatever else is held', async (t) => {
  // The terminal's login is the account's own, or one made outside the app.
  for (const account of ['p', 'outside']) {
    const { pc, id, select, fails, selected } = await fixture(t);
    await select(id);
    pc.signIn(CLAUDE, account);
    pc.plan({ refused: [join(pc.profiles, 'profiles.json'), pc.files().credentials] });
    assert.deepEqual(await fails('default'), [500, { code: 'INTERNAL_ERROR' }]);
    // What is told is the first failure.
    assert.match(pc.app.log(), /profiles\.json/);
    assert.deepEqual(pc.login(CLAUDE), [account, account]);
    assert.deepEqual(pc.login(CLAUDE, id), ['p', 'p']);
    assert.equal(await selected(), id);
    await pc.restart();
    assert.equal(await selected(), id);
  }
});
