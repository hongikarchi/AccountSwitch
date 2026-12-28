// When auto switch makes a switch (SPEC 2.3); which account it picks is in account-usage.test.mjs.
// Asked of a whole engine on a scratch computer whose minutes are short (helpers/accounts.mjs).
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { CLAUDE, CODEX, MINUTE, claudeUsage, computer, until } from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

/** Two Claude accounts, `a` of the terminal and `b`, whose use of the week the test sets. */
async function accounts(t, used) {
  const pc = await computer(t, { minute: 100 });
  const id = await pc.add(CLAUDE, 'B');
  pc.signIn(CLAUDE, 'a');
  pc.signIn(CLAUDE, 'b', id);
  pc.answers['claude usage'] = ({ token }) => [200, claudeUsage(0, used[token])];
  const inUse = async () => (await pc.ok('')).active[CLAUDE];
  return {
    pc,
    id,
    inUse,
    isUsed: (it) => until(async () => (await inUse()) === it, `use of ${it}`),
  };
}

test('auto switch moves an account at the threshold, then waits ten minutes', async (t) => {
  const used = { a: 50, b: 10 };
  const { pc, id, inUse, isUsed } = await accounts(t, used);
  const last = async () => (await pc.usage()).autoSwitch.last;
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  await pc.checked();
  assert.equal(await inUse(), 'default');
  used.a = 90;
  pc.advance(3 * MINUTE);
  await isUsed(id);
  const { at: first, ...made } = await last();
  assert.deepEqual(made, { provider: CLAUDE, from: 'default', to: id });
  // B soon reaches the threshold too: no ping-pong within the ten minutes...
  Object.assign(used, { a: 10, b: 95 });
  pc.advance(5 * MINUTE);
  await pc.checked();
  assert.equal(await inUse(), id);
  // ...unless B cannot be used at all.
  used.b = 100;
  pc.advance(3 * MINUTE);
  await isUsed('default');
  const { at: second } = await last();
  assert.ok(second > first);
  Object.assign(used, { a: 95, b: 10 });
  pc.advance(9 * MINUTE);
  await pc.checked();
  assert.equal(await inUse(), 'default');
  pc.advance(MINUTE);
  await isUsed(id);
  assert.ok((await last()).at > second);
});

test('auto switch needs its switch on, and reports a switch that failed', async (t) => {
  const used = { a: 95, b: 10 };
  const { pc, id, inUse, isUsed } = await accounts(t, used);
  const failure = async () => (await pc.usage()).autoSwitch.failure;
  await pc.usage();
  await pc.checked();
  assert.equal(await inUse(), 'default');

  const { config } = pc.files();
  const { signIn } = pc;
  writeFileSync(config, '{ broken');
  await pc.ok('/usage-settings', { autoSwitch: true, threshold: 90 });
  const { at, ...failed } = await until(failure, 'a failure');
  assert.deepEqual(failed, { provider: CLAUDE, to: id, code: 'DEFAULT_LOGIN_UNREADABLE' });
  assert.ok(Math.abs(Date.now() - Date.parse(at)) < MINUTE);
  assert.equal(await inUse(), 'default');
  // The use went back under the threshold: the failure is no longer shown.
  used.a = 50;
  pc.advance(3 * MINUTE);
  await until(async () => !(await failure()), 'the end of the failure');
  // Tried again at each look, without the ten minutes of a switch that worked.
  used.a = 95;
  pc.advance(3 * MINUTE);
  await until(failure, 'the failure again');
  signIn(CLAUDE, 'a');
  await isUsed(id);
  assert.equal(await failure(), undefined);
  assert.equal((await pc.ok('')).active[CODEX], 'default');
});
