// The Rust engine, which checks the setup itself (ADR-061), and the process of the Node engine that
// installs for it (ADR-059): when it is there, who has the login of Claude Code and who writes the
// state meanwhile, and what is left when either side goes.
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
const FAILED = [500, { code: 'INTERNAL_ERROR' }];
const GIT_RUN = { items: ['git'], mode: 'auto' };
/** A computer whose Claude Code works with its login until the file `finish` is there. */
const PLUGINS_HANG = {
  installs: true,
  present: ['C:\\Users\\tester\\.local\\bin\\claude.exe'],
  plugins: 'hangs',
};
/** What works with that login: a check of the engine itself, or a run of the process. */
const WITH_LOGIN = {
  check: ['POST', '/check', {}],
  run: ['POST', '/run', { items: ['figma'], mode: 'auto' }],
};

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
    env,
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
    /** Whether Claude Code works with the login, and lets it end. */
    works: () => written(calls).some(({ args }) => args?.[0] === 'plugin'),
    finish: () => writeFileSync(file('finish'), ''),
    state: () => JSON.parse(readFileSync(file(join('data', 'setup-state.json')), 'utf8')),
  };
}

const options = {
  concurrency: 4,
  skip: engine === 'node' && 'it is only the Rust engine that starts it',
};
describe('the setup of the Rust engine and its process', options, () => {
  test('a check needs no process, and is written down when that is asked for', async (t) => {
    const { setup, starts, state } = await rustEngine(t, { pc: { platform: 'win32' } });
    const [status, report] = await setup('POST', '/check', {});
    assert.deepEqual([status, report.results[0].status], [200, 'missing']);
    const [, { lastCheck, stateFile }] = await setup('GET', '');
    assert.deepEqual([lastCheck, stateFile], [report, 'missing']);

    // Who asks while one runs gets the same.
    const both = [setup('POST', '/check', {}), setup('POST', '/check', { record: true })];
    const [[, first], [, second]] = await Promise.all(both);
    assert.deepEqual(first, second);
    assert.notEqual(first.finishedAt, report.finishedAt);
    assert.equal(state().finishedAt, first.finishedAt);
    assert.deepEqual((await setup('GET', ''))[1].lastCheck, first);
    assert.deepEqual(starts(), []);
  });

  test('a check that cannot be written down failed, but is known', async (t) => {
    const held = join(root, 'held');
    const { setup, file } = await rustEngine(t, { held, pc: { platform: 'win32' } });
    const path = file(join('data', 'setup-state.json'));
    writeFileSync(path, '{}');
    writeFileSync(held, path);
    // First by the engine, then by the process.
    for (const _ of [0, 1]) {
      assert.deepEqual(await setup('POST', '/check', { record: true }), FAILED);
      assert.equal((await setup('GET', ''))[1].lastCheck.results[0].id, 'git');
      assert.equal(readFileSync(path, 'utf8'), '{}');
      await setup('GET', '/log');
    }
  });

  test('a check during a run and the run keep what the other wrote', async (t) => {
    const { setup, starts, calls, finish, state } = await rustEngine(t, {
      pc: { installs: true, winget: 'hangs' },
    });
    await setup('POST', '/run', GIT_RUN);
    await until(() => calls().some(({ program }) => /winget/.test(program)), 'the run works');
    assert.equal((await setup('POST', '/check', { record: true }))[0], 200);
    assert.deepEqual([state().mode, state().items.git.status], ['check', 'missing']);
    finish();
    await until(async () => !(await setup('GET', ''))[1].runActive, 'the run is over');
    const { mode, items } = state();
    assert.deepEqual([mode, items.git.status, items.uv.status], ['auto', 'done', 'missing']);
    assert.equal(starts().length, 1);
  });

  test('what looks for newer versions knows the last check', async (t) => {
    const pc = { installs: true, present: ['C:\\Program Files\\Git\\cmd\\git.exe'] };
    const { setup, starts } = await rustEngine(t, { idle: 300, pc });
    const news = async () => (await setup('GET', '/updates'))[1].updates.map(({ id }) => id);
    assert.deepEqual(await news(), []);
    // One that is there is told of a check, and the next one gets it at its start.
    await setup('POST', '/check', {});
    assert.deepEqual(await news(), ['git']);
    await until(() => !alive(starts()[0].pid), 'the process is gone');
    assert.deepEqual(await news(), ['git']);
    assert.equal(starts().length, 2);
  });

  test('the engine and its programs find what a check finds in a new PATH', async (t) => {
    if (!windows) return t.skip('PATH of a running program goes stale on Windows');
    const newPath = join(root, '새 폴더');
    mkdirSync(newPath);
    for (const name of ['codex.exe', 'node.exe']) writeFileSync(join(newPath, name), '');
    const { app, setup, starts } = await rustEngine(t, {
      env: { ACCOUNTSWITCH_CODEX_PATH: '' },
      pc: { platform: 'win32', newPath },
    });
    const ask = await openPage(app);
    const isThere = async () => (await ask('GET', '/api/v1/launcher'))[1].installed['codex-cli'];
    // The process is there before the check. What needs Node there fails as long as it finds none.
    const turnOn = async () => (await setup('PUT', '/low-usage-notice', { on: true }))[1].code;
    assert.deepEqual([await isThere(), await turnOn()], [false, 'HOOKS_NODE_MISSING']);
    assert.equal((await setup('POST', '/check', {}))[0], 200);
    assert.equal(await isThere(), true);
    assert.notEqual(await turnOn(), 'HOOKS_NODE_MISSING');
    assert.equal(starts().length, 1);
  });

  test('it is there from the first question that needs it until nobody asks any more', async (t) => {
    const { setup, starts } = await rustEngine(t, { idle: 700, pc: { platform: 'win32' } });
    assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    assert.deepEqual(await setup('GET', '/question-news'), [200, { on: false }]);
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: false }]);
    assert.deepEqual(await setup('POST', '/run', undefined), [400, { code: 'INVALID_INPUT' }]);
    assert.deepEqual(starts(), []);

    const answers = await Promise.all([
      setup('GET', '/log'),
      setup('GET', '/updates?fresh=1'),
      setup('POST', '/cancel'),
    ]);
    const [, report] = await setup('POST', '/check', {});
    assert.deepEqual(
      answers.map(([status]) => status),
      [200, 200, 409],
    );
    const [{ pid, options }, ...others] = starts();
    assert.deepEqual([options, others], [['--setup'], []]);
    assert.equal(alive(pid), true);
    await until(() => !alive(pid), 'the process is gone');

    // What it knew is not lost, neither for the page nor for the next one.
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
    await setup('GET', '/log');
    assert.deepEqual(await setup('GET', '/run'), [200, { run }]);
    await until(() => !alive(starts()[1].pid), 'the second process is gone');
    assert.deepEqual(await setup('GET', '/run'), [200, { run }]);
  });

  for (const [what, asked] of Object.entries(WITH_LOGIN))
    test(`a ${what} that works with the login of Claude Code and a switch wait for each other`, async (t) => {
      const engine = await rustEngine(t, { pc: PLUGINS_HANG });
      const { setup, starts, take, giveBack, isTaken, works, finish } = engine;
      take();
      await until(isTaken, 'the switch has the login');
      const answer = setup(...asked);
      await later(1000);
      assert.equal(works(), false);
      giveBack();
      await until(works, 'Claude Code works with the login');

      take();
      await later(500);
      assert.equal(isTaken(), false);
      finish();
      assert.equal((await answer)[0], 200);
      await until(isTaken, 'the switch has the login again');
      assert.equal(starts().length, what === 'run' ? 1 : 0);
    });

  test('one that is killed gives the login back, and the next question starts another', async (t) => {
    const { setup, starts, take, isTaken, works, app } = await rustEngine(t, { pc: PLUGINS_HANG });
    await setup(...WITH_LOGIN.run);
    await until(works, 'the run has the login');
    take();
    await later(200);
    assert.equal(isTaken(), false);
    process.kill(starts()[0].pid, 'SIGKILL');
    await until(isTaken, 'the switch has the login');
    await until(() => /The setup process ended by itself/.test(app.log()), 'why is told');
    assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    assert.equal((await setup('GET', '/log'))[0], 200);
    assert.equal(starts().length, 2);
  });

  test('one that hangs with the login is ended, one that works with it is not', async (t) => {
    const setupSign = 700;
    const works = await rustEngine(t, { pc: PLUGINS_HANG, setupSign });
    await works.setup(...WITH_LOGIN.run);
    await until(works.works, 'the run has the login');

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

    const [{ pid }, ...others] = works.starts();
    assert.deepEqual([alive(pid), others], [true, []]);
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
      assert.deepEqual(await setup('GET', '/log'), FAILED);
      assert.match(app.log(), why);
      assert.equal((await setup('GET', ''))[0], 200);
      assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    }
  });

  test('nothing of a run is left when the engine is killed', async (t) => {
    const pc = { installs: true, winget: 'hangs' };
    const { setup, starts, calls, app } = await rustEngine(t, { pc });
    await setup('POST', '/run', GIT_RUN);
    await until(() => calls().length, 'the run works');
    process.kill(app.pid, 'SIGKILL');
    await until(() => !alive(starts()[0].pid), 'everything is gone');
    // Windows ends the process itself; on a Mac it sees its input close, and ends its commands.
    if (!windows) assert.deepEqual(calls().at(-1), { aborted: 'winget' });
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
