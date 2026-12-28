// The Rust engine and the process of the Node engine that does the setup for it (ADR-059): when it is
// there, who has the login of Claude Code meanwhile, and what is left when either side goes.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LOW_USAGE_NOTICE, QUESTION_NEWS } from '../src/core/setup/own-hooks.ts';
import { compareEngines } from './helpers/engine/both-engines.mjs';
import {
  engine,
  engineTests,
  openPage,
  startEngine,
  written,
} from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);
const { platform } = process;
const windows = platform === 'win32';
const FAKE_CHECK = fileURLToPath(new URL('./helpers/fake-setup-check.mjs', import.meta.url));
const FAILED = [500, { code: 'INTERNAL_ERROR' }];
const GIT_RUN = { items: ['git'], mode: 'auto' };

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-bridge-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
let folders = 0;

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const later = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function until(what, name) {
  for (const end = Date.now() + 20_000; Date.now() < end; await later(10)) {
    const value = await what();
    if (value) return value;
  }
  throw new Error('Waited too long: ' + name);
}

/**
 * A Rust engine whose setup process writes its starts down and may go after `idle` milliseconds. What
 * is still there at the end of the test is ended by its process id.
 */
async function rustEngine(t, { idle = 60_000, env = {}, product, ...standIns } = {}) {
  const directory = join(root, String(folders++));
  mkdirSync(directory);
  const file = (name) => join(directory, name);
  const calls = file('calls');
  if (standIns.pc) standIns.pc = { calls, finish: file('finish'), ...standIns.pc };
  const app = await startEngine({
    directory: file('data'),
    product,
    env: { FAKE_CHECK_FILE: file('check'), ...env },
    standIns: {
      started: file('started'),
      setupIdle: idle,
      claudeLogin: file('login'),
      ...standIns,
    },
  });
  const starts = () => written(file('started'));
  t.after(async () => {
    await app.close().catch(() => {}); // Of a test that failed, or that killed it.
    for (const { pid } of starts()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  const ask = await openPage(app);
  return {
    app,
    file,
    calls: () => written(calls),
    starts,
    setup: (method, path, data) => ask(method, '/api/v1/setup' + path, data),
    /** Another part of the engine takes the login, as a switch does, or gives it back. */
    take: () => writeFileSync(file('login'), ''),
    giveBack: () => rmSync(file('login')),
    isTaken: () => existsSync(file('login.held')),
  };
}

const options = {
  concurrency: 4,
  skip: engine === 'node' && 'it is only the Rust engine that starts it',
};
describe('the setup process of the Rust engine', options, () => {
  test('it is there from the first question that needs it until nobody asks any more', async (t) => {
    const { setup, starts } = await rustEngine(t, { idle: 700, pc: { platform: 'win32' } });
    const [, before] = await setup('GET', '');
    assert.equal(before.lastCheck, null);
    assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    assert.deepEqual(await setup('GET', '/question-news'), [200, { on: false }]);
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: false }]);
    assert.deepEqual(await setup('POST', '/run', undefined), [400, { code: 'INVALID_INPUT' }]);
    assert.deepEqual(starts(), []);

    const answers = await Promise.all([
      setup('POST', '/check', {}),
      setup('GET', '/log'),
      setup('GET', '/updates?fresh=1'),
      setup('POST', '/cancel'),
    ]);
    assert.deepEqual(
      answers.map(([status]) => status),
      [200, 200, 200, 409],
    );
    const [{ pid, options }, ...others] = starts();
    assert.deepEqual([options, others], [['--setup'], []]);
    assert.equal(alive(pid), true);
    await until(() => !alive(pid), 'the process is gone');

    // What it knew is not lost, neither for the page nor for the next one.
    const [, report] = answers[0];
    assert.deepEqual((await setup('GET', ''))[1].lastCheck, report);
    assert.equal(starts().length, 1);
    assert.deepEqual(await setup('GET', '/log'), [200, { text: '' }]);
    assert.deepEqual((await setup('GET', ''))[1].lastCheck, report);
    assert.equal(starts().length, 2);
  });

  test('it stays as long as a run is active, and how the run ended stays known', async (t) => {
    const { setup, starts, file, calls } = await rustEngine(t, {
      idle: 200,
      pc: { installs: true, winget: 'hangs' },
    });
    assert.equal((await setup('POST', '/run', GIT_RUN))[0], 200);
    await until(() => calls().length, 'the run works');
    await later(1500);
    const [{ pid }] = starts();
    assert.equal(alive(pid), true);
    assert.equal((await setup('GET', ''))[1].runActive, true);
    writeFileSync(file('finish'), '');
    await until(() => !alive(pid), 'the process is gone');
    const [, { run }] = await setup('GET', '/run');
    assert.deepEqual([run.phase, run.items[0].status], ['finished', 'done']);
    const [, overview] = await setup('GET', '');
    assert.deepEqual([overview.runActive, overview.state.items.git.status], [false, 'done']);
    assert.equal(starts().length, 1);

    // The next process had no run, which changes nothing about how that one ended.
    await setup('POST', '/check', {});
    assert.deepEqual(await setup('GET', '/run'), [200, { run }]);
    await until(() => !alive(starts()[1].pid), 'the second process is gone');
    assert.deepEqual(await setup('GET', '/run'), [200, { run }]);
  });

  test('its commands on the login of Claude Code and a switch wait for each other', async (t) => {
    const setupCheck = [process.execPath, FAKE_CHECK, 'works with the lock'];
    const { setup, file, take, giveBack, isTaken } = await rustEngine(t, { setupCheck });
    const works = () => existsSync(file('check.locked'));
    take();
    await until(isTaken, 'the switch has the login');
    const check = setup('POST', '/check', {});
    await until(() => existsSync(file('check')), 'the check runs');
    await later(500);
    assert.equal(works(), false);
    giveBack();
    await until(works, 'the check has the login');

    take();
    await later(500);
    assert.equal(isTaken(), false);
    writeFileSync(file('check.finish'), '');
    assert.equal((await check)[0], 200);
    await until(isTaken, 'the switch has the login again');
  });

  test('one that is killed gives the login back, and the next question starts another', async (t) => {
    const setupCheck = [process.execPath, FAKE_CHECK, 'works with the lock'];
    const { setup, starts, file, take, isTaken, app } = await rustEngine(t, { setupCheck });
    const check = setup('POST', '/check', {});
    await until(() => existsSync(file('check.locked')), 'the check has the login');
    take();
    await later(200);
    assert.equal(isTaken(), false);
    process.kill(starts()[0].pid, 'SIGKILL');
    assert.deepEqual(await check, FAILED);
    assert.match(app.log(), /The setup process ended by itself/);
    await until(isTaken, 'the switch has the login');
    const { pid } = JSON.parse(readFileSync(file('check'), 'utf8'));
    await until(() => !alive(pid), 'its check is gone');
    assert.deepEqual(await setup('GET', '/log'), [200, { text: '' }]);
    assert.equal(starts().length, 2);
  });

  test('one that hangs with the login is ended, one that works with it is not', async (t) => {
    const setupSign = 700;
    const setupCheck = [process.execPath, FAKE_CHECK, 'works with the lock'];
    const works = await rustEngine(t, { setupCheck, setupSign });
    const check = works.setup('POST', '/check', {});
    await until(() => existsSync(works.file('check.locked')), 'the check has the login');

    // Wants the login, and says nothing any more once it has it, as one whose event loop stands still.
    const nodeEngine = join(root, 'hangs.mjs');
    writeFileSync(
      nodeEngine,
      `import { appendFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const { started } = JSON.parse(process.env.ACCOUNTSWITCH_TEST_STAND_INS);
      appendFileSync(started, JSON.stringify({ pid: process.pid }) + '\\n');
      createInterface({ input: process.stdin }).on('line', (line) => {
        const { ask, locked } = JSON.parse(line);
        if (ask) console.log('{"lock":true}');
        if (locked) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      });`,
    );
    const hangs = await rustEngine(t, { nodeEngine, setupSign });
    assert.deepEqual(await hangs.setup('GET', '/log'), FAILED);
    assert.match(hangs.app.log(), /The setup process hangs while it has the login/);
    assert.equal(alive(hangs.starts()[0].pid), false);
    hangs.take();
    await until(hangs.isTaken, 'a switch has the login');

    writeFileSync(works.file('check.finish'), '');
    assert.equal((await check)[0], 200);
    assert.equal(works.starts().length, 1);
  });

  test('a run of one that is killed is over, and is not started again', async (t) => {
    const pc = { installs: true, winget: 'hangs' };
    const { setup, starts, file, calls } = await rustEngine(t, { pc });
    await setup('POST', '/run', GIT_RUN);
    const marker = file(join('data', 'setup-running'));
    await until(() => calls().length && existsSync(marker), 'the run works');
    process.kill(starts()[0].pid, 'SIGKILL');
    await until(async () => (await setup('GET', '/run'))[1].run === null, 'the run is over');
    assert.equal(existsSync(marker), false);
    assert.equal((await setup('GET', ''))[1].runActive, false);
    const before = calls().length;
    assert.deepEqual(await setup('POST', '/cancel'), [409, { code: 'SETUP_RUN_NOT_ACTIVE' }]);
    assert.deepEqual([starts().length, calls().length], [2, before]);
  });

  test('without one the page hears that it failed, and the rest goes on', async (t) => {
    // The product looks for the program beside it, which is not there. The other one ends at once.
    for (const [given, why] of [
      [{ product: true }, /The setup process did not start/],
      [{ nodeEngine: join(root, 'nothing.mjs') }, /The setup process ended by itself/],
    ]) {
      const { setup, app } = await rustEngine(t, given);
      assert.deepEqual(await setup('POST', '/check', {}), FAILED);
      assert.match(app.log(), why);
      assert.equal((await setup('GET', ''))[0], 200);
      assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    }
  });

  for (const does of ['a check', 'a run'])
    test(`nothing of ${does} is left when the engine is killed`, async (t) => {
      const { setup, starts, file, calls, app } = await rustEngine(
        t,
        does === 'a run'
          ? { pc: { installs: true, winget: 'hangs' } }
          : { setupCheck: [process.execPath, FAKE_CHECK, 'works with the lock'] },
      );
      if (does === 'a run') {
        await setup('POST', '/run', GIT_RUN);
        await until(() => calls().length, 'the run works');
      } else {
        void setup('POST', '/check', {}).catch(() => {}); // Killed, it answers nothing.
        await until(() => existsSync(file('check.locked')), 'the check has the login');
      }
      const pids = starts().map(({ pid }) => pid);
      if (does === 'a check') pids.push(JSON.parse(readFileSync(file('check'), 'utf8')).pid);
      process.kill(app.pid, 'SIGKILL');
      await until(() => !pids.some(alive), 'everything is gone');
      // Windows ends the process itself; on a Mac it sees its input close, and ends its commands.
      if (does === 'a run' && !windows) assert.deepEqual(calls().at(-1), { aborted: 'winget' });
    });

  test('one that does not end with the engine is ended', async (t) => {
    const nodeEngine = join(root, 'stays.mjs');
    const says = `import { appendFileSync } from 'node:fs';
      const { started } = JSON.parse(process.env.ACCOUNTSWITCH_TEST_STAND_INS);
      appendFileSync(started, JSON.stringify({ pid: process.pid }) + '\\n');
      setInterval(() => {}, 1000);`;
    writeFileSync(nodeEngine, says);
    const { setup, starts, app } = await rustEngine(t, { nodeEngine });
    void setup('GET', '/log').catch(() => {});
    const [{ pid }] = await until(() => starts().length && starts(), 'it is there');
    const before = Date.now();
    await app.close();
    assert.ok(Date.now() - before < 12_000);
    assert.equal(alive(pid), false);
  });

  test('PATH is read again before the page hears whether the wizard opens', async (t) => {
    if (!windows) return t.skip('PATH of a running program goes stale on Windows');
    const folder = join(root, '프로그램');
    mkdirSync(folder);
    writeFileSync(join(folder, 'claude.exe'), '');
    const powershell = join(root, 'powershell.mjs');
    writeFileSync(
      powershell,
      `process.stdout.write(${JSON.stringify(`C:\\x;"${folder}" ;c:\\X`)})`,
    );
    const { setup } = await rustEngine(t, {
      env: { ACCOUNTSWITCH_CLAUDE_PATH: '' },
      programs: { powershell },
    });
    const [, { autoOpen }] = await setup('GET', '');
    const expected = { open: false, stateFileExists: false, claudeInstalled: true };
    assert.deepEqual(autoOpen, expected);
  });

  /** What the page asks, in an order that shows every answer that is not the same twice. */
  const alike = (text) => text.replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'a time');
  const switchOf = ({ script, hooks }, home) => ({
    [hooks[0].event]: [
      {
        hooks: [
          { type: 'command', command: 'node', args: [join(home, '.claude/skills', ...script)] },
        ],
      },
    ],
  });
  test('both engines answer the same and leave the same files', () =>
    compareEngines({
      alike,
      prepare: ({ directory, home }) => {
        mkdirSync(join(home, '.claude'));
        const hooks = {
          ...switchOf(QUESTION_NEWS, home),
          Stop: [{ hooks: [{ command: '한글' }] }],
        };
        writeFileSync(join(home, '.claude', 'settings.json'), '\uFEFF' + JSON.stringify({ hooks }));
        const items = { uv: { at: 'a', more: 1, version: '1', status: 'done' } };
        const state = { items, mode: 'auto', version: 1, more: true };
        writeFileSync(join(directory, 'setup-state.json'), JSON.stringify(state));
        writeFileSync(join(directory, 'setup-running'), '');
      },
      // On a pretend PC the Rust engine does not read PATH itself, so the calls are not compared.
      options: ({ home }) => ({
        standIns: { pc: { platform, home, realFiles: true, calls: join(root, 'calls') } },
      }),
      work: async ({ ask }) => {
        const answers = [];
        for (const [method, path, ...body] of [
          ['GET', ''],
          ['GET', '/question-news'],
          ['GET', '/low-usage-notice'],
          ['GET', '/updates'],
          ['POST', '/check', {}],
          ['GET', ''],
          ['GET', '/updates'],
          ['GET', '/run'],
          ['GET', '/log'],
          ['POST', '/check', { record: true }],
          ['POST', '/check', { record: 1 }],
          ['POST', '/check', ['\u2028']],
          ['GET', ''],
          ['POST', '/cancel'],
          ['POST', '/run', { items: [], mode: 'auto' }],
          ['POST', '/run/skip', { item: 'git' }],
          ['POST', '/run/retry', { item: 'nothing' }],
          ['PUT', '/question-news', { on: true }],
          ['PUT', '/low-usage-notice', { on: 1 }],
          ['PUT', '/low-usage-notice', { on: false }],
          ['GET', '/check'],
          ['DELETE', ''],
          ['GET', '/ai-settings'],
        ])
          answers.push([method, path, await ask(method, '/api/v1/setup' + path, ...body)]);
        return JSON.parse(alike(JSON.stringify(answers)));
      },
    }));

  test('turning a switch off is seen by the engine itself', async (t) => {
    const home = join(root, 'home');
    const settings = join(home, '.claude', 'settings.json');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(settings, JSON.stringify({ hooks: switchOf(LOW_USAGE_NOTICE, home) }));
    const { setup } = await rustEngine(t, { pc: { platform, home, realFiles: true } });
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: true }]);
    assert.deepEqual(await setup('PUT', '/low-usage-notice', { on: false }), [200, { on: false }]);
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: false }]);
  });
});
