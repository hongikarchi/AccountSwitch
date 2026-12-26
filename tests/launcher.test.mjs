import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  changedFrom,
  engine,
  engineTests,
  openPage,
  startEngine,
  written,
} from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// "터미널 열기" (SPEC 4), asked as the page asks it. What would open a terminal is written down.

const windows = process.platform === 'win32';
const windowsOnly = { skip: !windows };
// Every character a Windows folder may have that cmd treats specially, with Korean and a space.
const HOSTILE = "한글 폴더 A & echo INJECTED ^ %PATH% %^X% !USERNAME! (x) ';=,";
// The one command line there is. Written out here, so that a change of it is a change of this file.
const COMMAND_LINE =
  '/D /S /V:OFF /C "start "%ACCOUNTSWITCH_LAUNCH_TITLE%" "%ComSpec%" /D /S /V:OFF /K ' +
  '^"^"%^ACCOUNTSWITCH_LAUNCH_PROGRAM%^"^""';

/** A scratch folder; `start` gives an engine in it, which ends before the folder goes. */
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'accountswitch-launcher-'));
  const apps = [];
  let started = 0;
  t.after(async () => {
    await Promise.all(apps.map((app) => app.close()));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const folder = (name) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const program = (path) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), '');
    return join(root, path);
  };
  /** `claude` and `codex` are the programs; '' for one that is not installed. */
  async function start({ claude = '', codex = '', env, terminals } = {}) {
    const name = `engine-${++started}`;
    const opened = join(root, `${name}-opened`);
    const app = await startEngine({
      directory: join(root, name),
      home: folder('home'),
      env: { ACCOUNTSWITCH_CLAUDE_PATH: claude, ACCOUNTSWITCH_CODEX_PATH: codex, ...env },
      standIns: { opened, terminals },
    });
    apps.push(app);
    const ask = await openPage(app);
    return {
      app,
      status: async () => (await ask('GET', '/api/v1/launcher'))[1],
      open: (provider, folder) => ask('POST', '/api/v1/launcher/open', { provider, folder }),
      opened: () => written(opened),
    };
  }
  return { root, folder, program, start };
}

test('folders: only an existing local folder is accepted', windowsOnly, async (t) => {
  const { root, folder, program, start } = workspace(t);
  const { open } = await start({ claude: program('claude.exe') });
  const accepted = async (asked, target = asked) =>
    assert.deepEqual(await open('claude-cli', asked), [200, { folder: target }]);
  const refused = async (asked, code) =>
    assert.deepEqual(await open('claude-cli', asked), [409, { code }], JSON.stringify(asked));
  const ok = folder('ok');
  await accepted(ok);
  await accepted(folder(HOSTILE));
  // However it is written, the answer is the folder's one name.
  await accepted(ok.replaceAll('\\', '/') + '/', ok);
  await accepted(`${root}\\.\\nothing\\..\\\\ok`, ok);
  await refused(join(root, 'nothing'), 'FOLDER_NOT_FOUND');
  await refused(ok + '.', 'FOLDER_NOT_FOUND');
  await refused(program('a-file.txt'), 'FOLDER_NOT_FOUND');
  // There, but nobody may open it.
  await refused('C:\\System Volume Information', 'FOLDER_NOT_FOUND');
  await refused('\\\\server\\share', 'FOLDER_NETWORK');
  await refused('//server/share', 'FOLDER_NETWORK');
  await refused('\\\\?\\C:\\Windows', 'FOLDER_NETWORK');
  for (const bad of [
    '',
    'relative\\path',
    'C:relative',
    '\\Windows',
    'C:\\a"b',
    'C:\\a|b',
    'C:\\a<b',
    'C:\\a?',
    'C:\\a*',
    'C:\\a*\\..',
    'C:\\file.txt:stream',
    'C:\\a\nb',
    'C:\\a\0b',
    '가\\나',
  ])
    await refused(bad, 'FOLDER_INVALID');
});

test(
  'the window title is the folder name; a drive root has only its path',
  windowsOnly,
  async (t) => {
    const { folder, program, start } = workspace(t);
    const { open, opened } = await start({
      claude: program('claude.exe'),
      codex: program('codex.exe'),
    });
    await open('claude-cli', folder('내 프로젝트 & 2'));
    await open('claude-cli', 'C:\\');
    await open('codex-cli', folder('site'));
    assert.deepEqual(
      opened().map(({ options }) => options.env.ACCOUNTSWITCH_LAUNCH_TITLE),
      ['Claude Code - 내 프로젝트 & 2', 'Claude Code - C:\\', 'Codex - site'],
    );
  },
);

/** Windows in another spelling, to see that it is this variable that says where cmd.exe is. */
const otherCase = (text) =>
  text.replace(/./g, (it) => (it === it.toUpperCase() ? it.toLowerCase() : it.toUpperCase()));
const WINDOWS = windows ? otherCase(process.env.SystemRoot) : '';

test(
  'the terminal cannot inherit an account folder, a key or another session',
  windowsOnly,
  async (t) => {
    const { root, folder, program, start } = workspace(t);
    const claude = program('claude.exe');
    const { app, open, opened } = await start({
      claude,
      env: {
        SystemRoot: WINDOWS,
        comspec: join(root, 'planted', 'cmd.exe'),
        claude_config_dir: join(root, 'other-account'),
        CLAUDE_ENV_FILE: 'x',
        ANTHROPIC_API_KEY: 'x',
        CLAUDECODE: '1',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        CLAUDE_AGENT_SDK_VERSION: 'x',
        CLAUDE_OTHER: 'stays',
        OPENAI_API_KEY: 'stays',
      },
    });
    assert.equal((await open('claude-cli', folder('work')))[0], 200);
    // Everything else of the engine's environment is there as it was.
    assert.deepEqual(changedFrom(app, opened()[0].options.env), {
      COMSPEC: `${WINDOWS}\\System32\\cmd.exe`,
      CLAUDE_CONFIG_DIR: null,
      CLAUDE_ENV_FILE: null,
      ANTHROPIC_API_KEY: null,
      CLAUDECODE: null,
      CLAUDE_CODE_ENTRYPOINT: null,
      CLAUDE_AGENT_SDK_VERSION: null,
      ACCOUNTSWITCH_LAUNCH_TITLE: 'Claude Code - work',
      ACCOUNTSWITCH_LAUNCH_PROGRAM: claude,
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
    });
  },
);

test(
  'the Codex terminal cannot inherit an API key, an account folder or another session',
  windowsOnly,
  async (t) => {
    const { root, folder, program, start } = workspace(t);
    const codex = program('codex.exe');
    const { app, open, opened } = await start({
      codex,
      env: {
        SystemRoot: WINDOWS,
        OPENAI_API_KEY: 'x',
        openai_base_url: 'x',
        CODEX_API_KEY: 'x',
        CODEX_ACCESS_TOKEN: 'x',
        CODEX_AUTH_MODE: 'x',
        CODEX_HOME: join(root, 'other-account'),
        CODEX_THREAD_ID: 'x',
        CODEX_INTERNAL_ORIGINATOR: 'x',
        CODEX_CONFIG_PROFILE: 'x',
        CLAUDECODE: '1',
        CODEX_OTHER: 'stays',
        ANTHROPIC_API_KEY: 'stays',
      },
    });
    assert.equal((await open('codex-cli', folder('work')))[0], 200);
    const { COMSPEC, ...changed } = changedFrom(app, opened()[0].options.env);
    assert.equal(COMSPEC, `${WINDOWS}\\System32\\cmd.exe`);
    assert.deepEqual(changed, {
      OPENAI_API_KEY: null,
      OPENAI_BASE_URL: null,
      CODEX_API_KEY: null,
      CODEX_ACCESS_TOKEN: null,
      CODEX_AUTH_MODE: null,
      CODEX_HOME: null,
      CODEX_THREAD_ID: null,
      CODEX_INTERNAL_ORIGINATOR: null,
      CODEX_CONFIG_PROFILE: null,
      CLAUDECODE: null,
      ACCOUNTSWITCH_LAUNCH_TITLE: 'Codex - work',
      ACCOUNTSWITCH_LAUNCH_PROGRAM: codex,
    });
  },
);

test(
  'Codex from its npm package gets what npm wrapper script would set',
  windowsOnly,
  async (t) => {
    const { folder, program, start } = workspace(t);
    const vendor = 'node_modules\\@openai\\codex-win32-x64\\vendor\\bin\\codex.exe';
    for (const [place, inPackage] of [
      ['npm\\node_modules\\@openai\\codex', true],
      ['npm\\Node_Modules\\@OpenAI\\Codex', true],
      ['bin', false],
    ]) {
      const { open, opened } = await start({ codex: program(`${place}\\${vendor}`) });
      assert.equal((await open('codex-cli', folder('work')))[0], 200);
      const { env } = opened()[0].options;
      assert.equal(env.CODEX_MANAGED_BY_NPM, inPackage ? '1' : undefined);
      assert.equal(env.CODEX_MANAGED_PACKAGE_ROOT, inPackage ? folder(place) : undefined);
    }
  },
);

test('the folder and the program never appear on the command line', windowsOnly, async (t) => {
  const { folder, root, program, start } = workspace(t);
  const claude = program('bin & co\\claude.exe');
  const { open, opened } = await start({ claude });
  const target = folder(HOSTILE);
  assert.deepEqual(await open('claude-cli', target + '\\'), [200, { folder: target }]);
  assert.equal(opened().length, 1);
  const { command, args, options } = opened()[0];
  const cmd = join(process.env.SystemRoot, 'System32', 'cmd.exe');
  assert.equal(command.toLowerCase(), cmd.toLowerCase());
  assert.deepEqual(args, [COMMAND_LINE]);
  assert.ok(!COMMAND_LINE.includes(root));
  assert.equal(options.cwd, target);
  assert.equal(options.env.ACCOUNTSWITCH_LAUNCH_PROGRAM, claude);
  assert.equal(options.env.ACCOUNTSWITCH_LAUNCH_TITLE, `Claude Code - ${basename(target)}`);
  assert.equal(options.env.ComSpec, command);
  assert.equal(options.env.CLAUDE_CONFIG_DIR, undefined);
  // Rust knows no shell and does not tell the other two. The real cmd below understands the line only
  // as it is; no test sees there that the console stays hidden.
  if (engine === 'rust') return;
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.equal(options.windowsVerbatimArguments, true);
});

test('each button opens its own program', windowsOnly, async (t) => {
  const { folder, program, start } = workspace(t);
  const claude = program('claude.exe');
  const codex = program('codex.exe');
  const { open, opened } = await start({ claude, codex });
  const target = folder('p');
  await open('codex-cli', target);
  await open('claude-cli', target);
  const [first, second] = opened().map(({ options }) => options.env);
  assert.equal(first.ACCOUNTSWITCH_LAUNCH_PROGRAM, codex);
  assert.equal(first.ACCOUNTSWITCH_LAUNCH_TITLE, 'Codex - p');
  assert.equal(first.CLAUDE_CODE_DISABLE_TERMINAL_TITLE, undefined);
  assert.equal(second.ACCOUNTSWITCH_LAUNCH_PROGRAM, claude);
  assert.equal(second.ACCOUNTSWITCH_LAUNCH_TITLE, 'Claude Code - p');
});

test('open: refused before anything starts', async (t) => {
  const { root, folder, program, start } = workspace(t);
  const claude = program('claude.exe');
  const [there, without] = await Promise.all([
    start({ claude, codex: join(root, 'not-there.exe') }),
    start({ claude: '', codex: claude + '"' }),
  ]);
  const code = windows ? 'CLI_UNAVAILABLE' : 'UNSUPPORTED_PLATFORM';
  for (const [{ open }, provider, target, expected] of [
    [there, 'claude-cli', join(root, 'nothing'), windows ? 'FOLDER_NOT_FOUND' : code],
    [there, 'codex-cli', folder('c'), code],
    [without, 'claude-cli', folder('b'), code],
    [without, 'codex-cli', folder('d'), code],
    ...(windows ? [] : [[there, 'claude-cli', folder('a'), code]]),
  ])
    assert.deepEqual(await open(provider, target), [409, { code: expected }], target);
  assert.deepEqual([...there.opened(), ...without.opened()], []);
});

test('open: a start that fails is reported', windowsOnly, async (t) => {
  const { folder, program, start } = workspace(t);
  const ends = [1, 'error', 'throw'];
  const { open, opened } = await start({
    claude: program('claude.exe'),
    terminals: Object.fromEntries(ends.map((end) => [folder(`ends-${end}`), end])),
  });
  for (const end of ends)
    assert.deepEqual(await open('claude-cli', folder(`ends-${end}`)), [
      409,
      { code: 'LAUNCH_FAILED' },
    ]);
  assert.equal(opened().length, ends.length);
});

test('status: whether each CLI resolves, for the disabled buttons', async (t) => {
  const { program, start } = workspace(t);
  const { status } = await start({ claude: program('claude') });
  const { paseo, ...answer } = await status();
  // On a Mac the programs of the whole computer are looked for too.
  const codex =
    !windows && ['/opt/homebrew', '/usr/local'].some((it) => existsSync(it + '/bin/codex'));
  assert.deepEqual(answer, {
    platform: process.platform,
    installed: { 'claude-cli': true, 'codex-cli': codex },
  });
  assert.equal(typeof paseo, 'boolean');
});

test('of several copies of a CLI, the one its installer last put there is opened', async (t) => {
  const { root, folder, program, start } = workspace(t);
  const system = windows
    ? ['"C:\\one stray quote', `${process.env.SystemRoot}\\System32`]
    : ['/usr/bin'];
  const PATH = [...system, folder('bin')];
  const { status, open, opened } = await start({ env: { PATH: PATH.join(delimiter) } });
  if (!windows) {
    // Only whether it is there: there is no launcher on a Mac.
    for (const name of ['bin/codex', 'home/.local/bin/codex', 'home/.local/node/bin/codex']) {
      const file = program(name);
      assert.equal((await status()).installed['codex-cli'], true, name);
      rmSync(file);
    }
    return;
  }
  const none = { 'claude-cli': false, 'codex-cli': false };
  assert.deepEqual((await status()).installed, none);
  const app = (version) => `home\\AppData\\Local\\OpenAI\\Codex\\bin\\${version}\\codex.exe`;
  const npm = 'home\\AppData\\Roaming\\npm\\node_modules';
  // Each is looked for before the ones above it.
  for (const [provider, path, changed] of [
    ['claude-cli', 'bin\\claude.exe'],
    ['claude-cli', `${npm}\\@anthropic-ai\\claude-code\\bin\\claude.exe`],
    ['claude-cli', 'home\\.local\\bin\\claude.exe'],
    ['codex-cli', 'bin\\codex.exe'],
    ['codex-cli', app('2.0'), 1000],
    ['codex-cli', app('1.0'), 2000],
    [
      'codex-cli',
      `${npm}\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`,
    ],
  ]) {
    const file = program(path);
    if (changed) utimesSync(file, changed, changed);
    assert.equal((await open(provider, root))[0], 200, path);
    assert.equal(opened().at(-1).options.env.ACCOUNTSWITCH_LAUNCH_PROGRAM, file);
  }
  assert.deepEqual((await status()).installed, { 'claude-cli': true, 'codex-cli': true });
});

/** The output of a terminal without a window, once it holds what `done` looks for. */
async function outputOf(file, done) {
  for (let left = 600; left; left--) {
    // cmd writes the ANSI code page; the assertions read only the ASCII part.
    const text = existsSync(file) ? readFileSync(file, 'latin1') : '';
    if (done(text)) return text;
    await setTimeout(50);
  }
  assert.fail('the terminal never came so far: ' + readFileSync(file, 'latin1'));
}

// The real cmd, in a hidden console, through the same fixed command line. `start /B` is the only
// difference: it stays in that console, so no window can open. A copy of hostname.exe plays
// Claude Code, in a folder with every special character, and /K ends when its input runs out.
test(
  'real cmd: nothing in the names is parsed, and it runs in the folder',
  windowsOnly,
  async (t) => {
    const { root, folder, start } = workspace(t);
    const target = folder(HOSTILE);
    const claude = join(folder(HOSTILE + ' bin'), 'claude.exe');
    copyFileSync(join(process.env.SystemRoot, 'System32', 'hostname.exe'), claude);
    const file = join(root, 'output');
    const { open } = await start({ claude, terminals: { [target]: { output: file } } });
    assert.deepEqual(await open('claude-cli', target), [200, { folder: target }]);
    const output = await outputOf(file, (text) => text.trimEnd().endsWith('>'));
    const lines = output.split(/\r?\n/);
    assert.ok(lines.includes(hostname()), 'the program ran: ' + output);
    // /K kept cmd open at a prompt showing the folder, with %PATH% and !USERNAME! left as written.
    assert.ok(
      output.trimEnd().endsWith("A & echo INJECTED ^ %PATH% %^X% !USERNAME! (x) ';=,>"),
      'the prompt: ' + output,
    );
    assert.ok(!lines.some((line) => line.trim().startsWith('INJECTED')), 'nothing ran: ' + output);
  },
);

test('a terminal that stays open keeps nothing of an engine that ends', windowsOnly, async (t) => {
  const { root, folder, start } = workspace(t);
  const file = join(root, 'output');
  const claude = join(root, 'claude.cmd');
  // Runs until the test lets it go, and not for ever when the test fails before.
  const wait = '@for /L %%i in (1,1,20) do @if not exist go ping -n 2 127.0.0.1 >nul';
  writeFileSync(claude, `@echo begun[%ANTHROPIC_API_KEY%]\r\n${wait}\r\n@echo done\r\n`);
  const target = folder('work');
  const { app, open } = await start({
    claude,
    env: { ANTHROPIC_API_KEY: 'x' },
    terminals: { [target]: { output: file } },
  });
  assert.equal((await open('claude-cli', target))[0], 200);
  const begun = await outputOf(file, (text) => /begun\[.*\]/.test(text));
  assert.match(begun, /begun\[\]/, 'the program sees no key');
  // Waits, as the PC program does, until nobody can write to the engine's output any more.
  await app.close();
  assert.ok(!readFileSync(file, 'latin1').includes('done'), 'the terminal still runs');
  writeFileSync(join(target, 'go'), '');
  await outputOf(file, (text) => text.includes('done'));
});
