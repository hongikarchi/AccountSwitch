// SPEC 2.5: when the page asks the server again, and that it does not while it is out of sight.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startBeat } from '../src/ui/shared/beat.ts';

/** A page that can go out of sight, a clock that waits, and the readings so far. */
function page(t) {
  const document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.document = document;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answered = () => new Promise((resolve) => setImmediate(resolve));
  const seen = {
    readings: 0,
    read: async () => void seen.readings++,
    async hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      await answered();
    },
    /** Second by second, with each answer in between. */
    async pass(seconds) {
      for (let i = 0; i < seconds; i++) {
        t.mock.timers.tick(1000);
        await answered();
      }
    },
    answered,
  };
  return seen;
}

test('reads at once and again after each answer, until it is stopped', async (t) => {
  const seen = page(t);
  const stop = startBeat(seen.read, 2000);
  assert.equal(seen.readings, 1);
  await seen.answered();
  await seen.pass(10);
  assert.equal(seen.readings, 6);
  stop();
  await seen.pass(10);
  await seen.hide(true);
  await seen.hide(false);
  assert.equal(seen.readings, 6);
});

test('asks nothing out of sight, and once at once when shown again', async (t) => {
  const seen = page(t);
  t.after(startBeat(seen.read, 2000));
  await seen.answered();
  await seen.hide(true);
  await seen.pass(60);
  assert.equal(seen.readings, 1);
  await seen.hide(false);
  assert.equal(seen.readings, 2);
  // One row of readings again, not two.
  await seen.pass(10);
  assert.equal(seen.readings, 7);
});

test('started out of sight, it waits until the page is shown', async (t) => {
  const seen = page(t);
  await seen.hide(true);
  t.after(startBeat(seen.read, 2000));
  await seen.pass(10);
  assert.equal(seen.readings, 0);
  await seen.hide(false);
  assert.equal(seen.readings, 1);
});

test('a sign-in under way is followed out of sight too', async (t) => {
  const seen = page(t);
  t.after(startBeat(seen.read, 1000, true));
  await seen.answered();
  await seen.hide(true);
  const before = seen.readings;
  await seen.pass(10);
  assert.equal(seen.readings, before + 10);
});

test('an answer that comes late does not start a second row of readings', async (t) => {
  const seen = page(t);
  const answers = [];
  t.after(startBeat(() => (seen.readings++, new Promise((done) => answers.push(done))), 1000));
  await seen.hide(true);
  await seen.hide(false);
  assert.equal(seen.readings, 2);
  for (const done of answers) done();
  await seen.answered();
  await seen.pass(1);
  assert.equal(seen.readings, 3);
});
