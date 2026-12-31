// The setup as the page and the PC program meet it, by the engine in a process of its own: who writes
// the state and has the login of Claude Code meanwhile, what a second page sees, and what is left when
// the engine goes in the middle of a run (SPEC 3.4, 3.7).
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
import { compareRecorded } from './helpers/engine/recorded.mjs';
import { setupOn } from './helpers/engine/runs.mjs';
import {
  engine,
  engineTests,
  openPage,
  startEngine,
  written,
} from './helpers/engine/start-engine.mjs';
import { catalogFor, switchFacts } from './helpers/setup-facts.mjs';
import { CLAUDE_CONFIG, fakePc, ok } from './helpers/setup-install-helpers.mjs';

const { test } = engineTests();
const { platform } = process;
const windows = platform === 'win32';
const FAILED = [500, { code: 'INTERNAL_ERROR' }];
const NO_RUN = [409, { code: 'SETUP_RUN_NOT_ACTIVE' }];
const GIT_RUN = { items: ['git'], mode: 'auto' };
/** A computer whose winget installs Git once the file `finish` is there. */
const GIT_HANGS = { installs: true, winget: 'hangs' };
/**
 * What works with the login of Claude Code, and the command of Claude Code that then goes on until the
 * file `finish` is there: a check, a run that adds a plugin, and one that takes a connection of ours
 * out of ~/.claude.json.
 */
const WITH_LOGIN = {
  'a check': [['/check', {}], 'plugin'],
  'an install': [['/run', { items: ['figma'], mode: 'auto' }], 'plugin'],
  'a clean-up of ~/.claude.json': [
    ['/run', { items: ['shared-mcp'], mode: 'auto', replace: ['shared-mcp'] }],
    'mcp',
  ],
};
const OUR_CONNECTION = { type: 'http', url: 'http://127.0.0.1:26929/mcp' };
const claudeHangs = (hangs) => ({
  installs: true,
  present: ['C:\\Users\\tester\\.local\\bin\\claude.exe'],
  files: { [CLAUDE_CONFIG]: JSON.stringify({ mcpServers: { cordyceps: OUR_CONNECTION } }) },
  hangs,
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-setup-engine-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
let folders = 0;

const later = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function until(what, name) {
  for (const end = Date.now() + 20_000; Date.now() < end; await later(10)) {
    const value = await what();
    if (value) return value;
  }
  throw new Error('Waited too long: ' + name);
}

/** An engine on the pretend PC `pc`, by default in a new folder. */
async function start(t, { folder, env = {}, product, ...standIns } = {}) {
  if (!folder) mkdirSync((folder = join(root, String(folders++))));
  const file = (name) => join(folder, name);
  const calls = file('calls');
  if (standIns.pc) standIns.pc = { calls, finish: file('finish'), ...standIns.pc };
  const app = await startEngine({
    directory: file('data'),
    product,
    env,
    standIns: { claudeLogin: file('login'), ...standIns },
  });
  t.after(() => app.close().catch(() => {})); // Of a test that failed, or that killed it.
  /** A page of its own, as after loading it again. */
  const page = async () => {
    const ask = await openPage(app);
    return (method, path, data) => ask(method, '/api/v1/setup' + path, data);
  };
  return {
    app,
    folder,
    page,
    setup: await page(),
    /** Another part of the engine takes the login, as a switch does, or gives it back. */
    take: () => writeFileSync(file('login'), ''),
    giveBack: () => rmSync(file('login')),
    isTaken: () => existsSync(file('login.held')),
    /** Whether this command goes on or is over. */
    began: (name) =>
      written(calls).some(({ program, args }) => program?.includes(name) || args?.[0] === name),
    finish: () => writeFileSync(file('finish'), ''),
    state: () => JSON.parse(readFileSync(file(join('data', 'setup-state.json')), 'utf8')),
    /** What the PC program looks at when the user quits. */
    isMarked: () => existsSync(file(join('data', 'setup-running'))),
  };
}

const rustOnly = (why) => ({ skip: engine === 'node' && why });
const STAND_IN = rustOnly('only the Rust engine has this stand-in');
const windowsOnly = !windows && 'PATH of a running program goes stale on Windows';
describe('the setup of an engine in its own process', { concurrency: 4 }, () => {
  const oneByOne = rustOnly('the pretend PC keeps the Node engine from hearing a second question');
  test(
    'a check is known to who asks next, and written down when that is asked for',
    oneByOne,
    async (t) => {
      const { setup, state } = await start(t, { pc: { platform: 'win32' } });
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
    },
  );

  test('a check that cannot be written down failed, but is known', async (t) => {
    const held = join(root, 'held');
    const { setup, folder } = await start(t, { held, pc: { platform: 'win32' } });
    const path = join(folder, 'data', 'setup-state.json');
    writeFileSync(path, '{}');
    writeFileSync(held, path);
    assert.deepEqual(await setup('POST', '/check', { record: true }), FAILED);
    assert.equal((await setup('GET', ''))[1].lastCheck.results[0].id, 'git');
    assert.equal(readFileSync(path, 'utf8'), '{}');
  });

  test('a check during a run and the run keep what the other wrote', async (t) => {
    const { setup, began, finish, state } = await start(t, { pc: GIT_HANGS });
    await setup('POST', '/run', GIT_RUN);
    await until(() => began('winget'), 'the run works');
    assert.equal((await setup('POST', '/check', { record: true }))[0], 200);
    assert.deepEqual([state().mode, state().items.git.status], ['check', 'missing']);
    finish();
    await until(async () => !(await setup('GET', ''))[1].runActive, 'the run is over');
    const { mode, items } = state();
    assert.deepEqual([mode, items.git.status, items.uv.status], ['auto', 'done', 'missing']);
  });

  test('the engine and its programs find what a check finds in a new PATH', async (t) => {
    if (windowsOnly) return t.skip(windowsOnly);
    const newPath = join(root, '새 폴더');
    mkdirSync(newPath);
    for (const name of ['codex.exe', 'node.exe']) writeFileSync(join(newPath, name), '');
    const { app, setup } = await start(t, {
      env: { ACCOUNTSWITCH_CODEX_PATH: '' },
      pc: { platform: 'win32', newPath },
    });
    const ask = await openPage(app);
    const isThere = async () => (await ask('GET', '/api/v1/launcher'))[1].installed['codex-cli'];
    // What needs Node there fails as long as it finds none.
    const turnOn = async () => (await setup('PUT', '/low-usage-notice', { on: true }))[1].code;
    assert.deepEqual([await isThere(), await turnOn()], [false, 'HOOKS_NODE_MISSING']);
    assert.equal((await setup('POST', '/check', {}))[0], 200);
    assert.equal(await isThere(), true);
    assert.notEqual(await turnOn(), 'HOOKS_NODE_MISSING');
  });

  test('what an install added to PATH is found by the run and by the next check', async (t) => {
    const folder = 'D:\\Tools';
    const pc = fakePc({
      on: (_request, name, pc) => {
        if (name !== 'winget') return undefined;
        pc.add(folder + '\\git.exe');
        pc.rawUserPath += ';' + folder;
        return ok();
      },
    });
    const directory = join(root, String(folders++));
    mkdirSync(directory);
    const service = await setupOn(pc, directory);
    t.after(() => service.close());
    const git = ({ results }) => results.find(({ id }) => id === 'git').status;
    assert.equal(git(await service.check()), 'missing');
    await service.start(GIT_RUN);
    await until(() => service.progress().phase !== 'running', 'the run is over');
    assert.equal(service.progress().items[0].status, 'done');
    assert.ok(pc.env.PATH.includes(folder), 'the engine has the new PATH');
    assert.equal(git(await service.check()), 'installed');
  });

  test('a page that is loaded again during a run goes on with it, and how it ended stays known', async (t) => {
    const { setup, page, began, finish, isMarked } = await start(t, { pc: GIT_HANGS });
    assert.deepEqual(await setup('GET', '/run'), [200, { run: null }]);
    assert.equal(isMarked(), false);
    assert.equal((await setup('POST', '/run', GIT_RUN))[0], 200);
    await until(() => began('winget'), 'the run works');
    assert.equal(isMarked(), true);

    const again = await page();
    const [, overview] = await again('GET', '');
    assert.equal(overview.runActive, true);
    const [, { run }] = await again('GET', '/run');
    assert.deepEqual([run.phase, run.items[0].status], ['running', 'running']);
    const another = [409, { code: 'SETUP_RUN_ACTIVE' }];
    assert.deepEqual(await again('POST', '/run', GIT_RUN), another);
    assert.deepEqual(await again('PUT', '/low-usage-notice', { on: false }), another);
    finish();
    await until(async () => !(await again('GET', ''))[1].runActive, 'the run is over');
    assert.equal(isMarked(), false);
    const [, ended] = await setup('GET', '/run');
    assert.deepEqual([ended.run.phase, ended.run.items[0].status], ['finished', 'done']);
    assert.deepEqual(await (await page())('GET', '/run'), [200, ended]);
  });

  test('a page that is loaded again can end the run', async (t) => {
    const pc = { ...GIT_HANGS, cancelGraceMs: 100 };
    const { setup, page, folder, began } = await start(t, { pc });
    await setup('POST', '/run', GIT_RUN);
    await until(() => began('winget'), 'the run works');
    const again = await page();
    assert.equal((await again('POST', '/cancel'))[1].run.cancelling, true);
    await until(async () => !(await again('GET', ''))[1].runActive, 'the run is over');
    assert.equal((await setup('GET', '/run'))[1].run.phase, 'cancelled');
    assert.deepEqual(
      written(join(folder, 'calls')).filter(({ aborted }) => aborted),
      [{ aborted: 'winget' }],
    );
    assert.deepEqual(await again('POST', '/cancel'), NO_RUN);
  });

  for (const [what, [[path, data], command]] of Object.entries(WITH_LOGIN))
    test(
      `${what} that works with the login of Claude Code and a switch wait for each other`,
      STAND_IN,
      async (t) => {
        const engine = await start(t, { pc: claudeHangs(command) });
        const { setup, take, giveBack, isTaken, began, finish } = engine;
        take();
        await until(isTaken, 'the switch has the login');
        const answer = setup('POST', path, data);
        await later(1000);
        assert.equal(began(command), false);
        giveBack();
        await until(() => began(command), 'Claude Code works with the login');

        take();
        await later(500);
        assert.equal(isTaken(), false);
        finish();
        assert.equal((await answer)[0], 200);
        await until(isTaken, 'the switch has the login again');
      },
    );

  test('an engine that is killed in the middle of a run leaves nothing of it to the next one', async (t) => {
    const killed = await start(t, { pc: GIT_HANGS });
    await killed.setup('POST', '/run', GIT_RUN);
    await until(() => killed.began('winget'), 'the run works');
    process.kill(killed.app.pid, 'SIGKILL');
    await killed.app.close().catch(() => {}); // It did not end well.
    assert.equal(killed.isMarked(), true);

    const next = await start(t, { folder: killed.folder, pc: GIT_HANGS });
    assert.equal(next.isMarked(), false);
    assert.equal((await next.setup('GET', ''))[1].runActive, false);
    assert.deepEqual(await next.setup('GET', '/run'), [200, { run: null }]);
    assert.deepEqual(await next.setup('POST', '/cancel'), NO_RUN);
    // Nobody but the user starts it again.
    next.finish();
    assert.equal((await next.setup('POST', '/run', GIT_RUN))[0], 200);
    await until(async () => !(await next.setup('GET', ''))[1].runActive, 'the run is over');
    assert.equal(next.state().items.git.status, 'done');
  });

  test('PATH is read again before the page hears whether the wizard opens', STAND_IN, async (t) => {
    if (windowsOnly) return t.skip(windowsOnly);
    const folder = join(root, '프로그램');
    mkdirSync(folder);
    writeFileSync(join(folder, 'claude.exe'), '');
    const powershell = join(root, 'powershell.mjs');
    writeFileSync(
      powershell,
      `process.stdout.write(${JSON.stringify(`C:\\x;"${folder}" ;c:\\X`)})`,
    );
    const { setup } = await start(t, {
      env: { ACCOUNTSWITCH_CLAUDE_PATH: '' },
      programs: { powershell },
    });
    const [, { autoOpen }] = await setup('GET', '');
    const expected = { open: false, stateFileExists: false, claudeInstalled: true };
    assert.deepEqual(autoOpen, expected);
  });

  const switchOf = ({ script, hooks }, home) => ({
    [hooks[0].event]: [
      {
        hooks: [{ type: 'command', command: 'node', args: [join(home, '.claude/skills', script)] }],
      },
    ],
  });
  test('the engine answers what was recorded and leaves the same files', (t) => {
    const catalog = catalogFor(platform);
    let report = null;
    /** Without what differs by system or with the facts of the setup, which is looked at here. */
    const recorded = ([status, body]) => {
      const { catalog: shown, lastCheck, platform: on, results, state, text, ...said } = body;
      if (on) assert.equal(on, platform);
      if (shown) assert.deepEqual([shown, lastCheck], [catalog, report]);
      if (results) {
        report = body;
        const ids = results.map(({ id }) => id);
        assert.deepEqual(
          ids,
          catalog.items.map(({ id }) => id),
        );
        return [status, 'a report'];
      }
      if (state?.mode === 'check')
        assert.deepEqual(
          Object.entries(state.items)
            .map(([id, item]) => [id, item.status])
            .sort(),
          report.results.map(({ id, status }) => [id, status]).sort(),
        );
      if (state) said.state = { ...state, items: { uv: state.items.uv, git: state.items.git } };
      if (text) said.text = text.replace(/가+/, (all) => `가 ${all.length} times`);
      return [status, said];
    };
    const alike = (text) =>
      text
        .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'a time')
        // The state file has the items of this system.
        .replace(/,\n {4}"(?!git"|uv")[a-z-]+": \{[^}]*\}/g, '');
    return compareRecorded(t, {
      alike,
      prepare: ({ directory, home }) => {
        mkdirSync(join(home, '.claude'));
        const hooks = {
          ...switchOf(switchFacts.questionNews, home),
          Stop: [{ hooks: [{ command: '한글' }] }],
        };
        writeFileSync(join(home, '.claude', 'settings.json'), '\uFEFF' + JSON.stringify({ hooks }));
        const items = { uv: { at: 'a', more: 1, version: '1', status: 'done' } };
        const state = { items, mode: 'auto', version: 1, more: true };
        writeFileSync(join(directory, 'setup-state.json'), JSON.stringify(state));
        writeFileSync(join(directory, 'setup-running'), '');
        // Longer than what the page gets, which would begin in the middle of a character.
        const today = new Date();
        const day = [today.getMonth() + 1, today.getDate()].map((it) =>
          String(it).padStart(2, '0'),
        );
        const log = `setup-${[today.getFullYear(), ...day].join('-')}.log`;
        mkdirSync(join(directory, 'logs'));
        writeFileSync(join(directory, 'logs', log), '가'.repeat(30_000) + '\n');
      },
      // On a pretend PC the Rust engine does not read PATH itself, so the calls are not compared.
      options: ({ home }) => ({
        standIns: { pc: { platform, home, realFiles: true, calls: join(root, 'calls') } },
      }),
      work: async ({ ask }) => {
        const answers = [];
        for (const [method, path, body] of [
          ['GET', ''],
          ['GET', '/question-news'],
          ['GET', '/low-usage-notice'],
          ['GET', '/updates'],
          ['POST', '/check', {}],
          ['GET', ''],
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
          answers.push([
            method,
            path,
            ...recorded(await ask(method, '/api/v1/setup' + path, body)),
          ]);
        return JSON.parse(alike(JSON.stringify(answers)));
      },
    });
  });

  test('turning a switch off is seen by the engine itself', async (t) => {
    const home = join(root, 'home');
    const settings = join(home, '.claude', 'settings.json');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(settings, JSON.stringify({ hooks: switchOf(switchFacts.lowUsageNotice, home) }));
    const { setup } = await start(t, { pc: { platform, home, realFiles: true } });
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: true }]);
    assert.deepEqual(await setup('PUT', '/low-usage-notice', { on: false }), [200, { on: false }]);
    assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on: false }]);
    // Of a file with another form nothing is known.
    const { UserPromptSubmit } = switchOf(switchFacts.lowUsageNotice, home);
    for (const hooks of [{ UserPromptSubmit }, { UserPromptSubmit: UserPromptSubmit[0] }]) {
      const is = Array.isArray(hooks.UserPromptSubmit);
      for (const [text, on] of [
        [JSON.stringify({ hooks }), is],
        [JSON.stringify({ hooks }) + ',', false],
        [JSON.stringify([{ hooks }]), false],
      ]) {
        writeFileSync(settings, text);
        assert.deepEqual(await setup('GET', '/low-usage-notice'), [200, { on }], text);
      }
    }
  });
});
