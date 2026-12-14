import test from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import {
  blendListsModule,
  DEFAULT_TIMEOUTS,
  refreshEnginePath,
  runChecks,
  versionMatches,
} from '../src/core/setup/checks.ts';
import { expandPath, pathHasFolder, rebuildPath } from '../src/core/setup/environment.ts';
import { roleNote } from '../src/core/setup/role-note.ts';
import { CLOSE_TRAY_COMMAND } from '../src/core/setup/rhinomcp-tray.ts';
import { blenderStartupScript } from '../src/core/setup/blender-startup.ts';

const HOME = 'C:\\Users\\tester';
const APPDATA = `${HOME}\\AppData\\Roaming`;
const LOCAL = `${HOME}\\AppData\\Local`;
const BIN = `${HOME}\\.local\\bin`;
const PROGRAMS = 'C:\\Program Files';
const SECRET = 'do-not-leak-this-value';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false });
const fail = (stderr = '', code = 1) => ({ code, stdout: '', stderr, timedOut: false });
const timedOut = () => ({ code: null, stdout: '', stderr: '', timedOut: true });

const CLAUDE_CONFIG = `${HOME}\\.claude.json`;
const mcpConfig = (servers, over = {}) =>
  JSON.stringify({ oauthAccount: { emailAddress: SECRET }, mcpServers: servers, ...over });
const uvx = (...args) => ({ type: 'stdio', command: 'uvx', args, env: { TOKEN: SECRET } });
const http = (url) => ({ type: 'http', url, headers: { Authorization: `Bearer ${SECRET}` } });

const snapshot = (over = {}) => ({
  machinePath: 'C:\\Windows\\System32;C:\\Tools',
  userPath: `${BIN};%USERPROFILE%\\extra`,
  pythonUtf8: '1',
  documents: `${HOME}\\Documents`,
  executionPolicy: {
    MachinePolicy: 'Undefined',
    UserPolicy: 'Undefined',
    CurrentUser: 'RemoteSigned',
  },
  zwcadInstalls: [],
  zwcadCom: null,
  ...over,
});

/**
 * A pretend PC. `answers` maps a command's file name (lower case, no extension) to a function of
 * its arguments. Files and folders exist only when listed.
 */
function fakePc({ files = [], folders = {}, contents = {}, answers = {}, snap = snapshot() } = {}) {
  const calls = [];
  const fileSet = new Set(files);
  const deps = {
    platform: 'win32',
    env: {
      PATH: 'C:\\stale',
      USERPROFILE: HOME,
      APPDATA,
      LOCALAPPDATA: LOCAL,
      ProgramFiles: PROGRAMS,
      SystemRoot: 'C:\\Windows',
      CLAUDE_CONFIG_DIR: 'C:\\account',
      ANTHROPIC_API_KEY: 'k',
      OPENAI_API_KEY: 'k',
    },
    home: HOME,
    concurrency: 6,
    timeouts: DEFAULT_TIMEOUTS,
    exists: (path) => fileSet.has(path),
    listFolders: (path) => folders[path] ?? [],
    listFiles: (path) =>
      [...fileSet]
        .filter((file) => win32.dirname(file) === path)
        .map((file) => win32.basename(file)),
    readFile: (path) => (contents[path] === undefined ? undefined : Buffer.from(contents[path])),
    readFileLater: async (path) => deps.readFile(path),
    executable: () => undefined,
    exclusive: (task) => task(),
    run: async (request) => {
      calls.push(request);
      const name = win32
        .basename(request.program)
        .replace(/\.[^.]+$/, '')
        .toLowerCase();
      if (name === 'powershell') return snap ? ok(JSON.stringify(snap)) : fail();
      return answers[name]?.(request.args, request) ?? fail();
    },
  };
  return { deps, calls };
}
const statusOf = (report, id) => report.results.find((result) => result.id === id);

test('nothing installed: everything is missing, and no command runs for what cannot run', async () => {
  const { deps, calls } = fakePc();
  const report = await runChecks(deps);
  assert.equal(report.supported, true);
  assert.equal(report.pathSource, 'registry');
  const programs = calls.map((call) => win32.basename(call.program));
  assert.deepEqual(programs, ['powershell.exe']);
  for (const result of report.results) {
    // No connection of an earlier version is left either, so that one is done.
    if (['env', 'shared-mcp'].includes(result.id)) continue;
    assert.equal(result.status, 'missing', result.id);
  }
  assert.deepEqual(statusOf(report, 'codex').waitingFor, ['node']);
  assert.deepEqual(statusOf(report, 'rhinomcp-plugin').waitingFor, ['rhino']);
  assert.equal(statusOf(report, 'py-packages').missingPackages.length, 15);
});

test('PATH is rebuilt from the registry, in memory, before the checks look', async () => {
  const { deps } = fakePc({
    files: ['C:\\Tools\\git.exe'],
    answers: { git: () => ok('git version 2.56.0.windows.4\n') },
  });
  const report = await runChecks(deps);
  assert.equal(deps.env.PATH, `C:\\Windows\\System32;C:\\Tools;${BIN};${HOME}\\extra`);
  const git = statusOf(report, 'git');
  assert.equal(git.status, 'installed');
  assert.equal(git.foundVersion, '2.56.0.windows.4');
  assert.equal(git.notOnPath, undefined);
});

test('a failed registry read keeps the PATH the engine had, and says so', async () => {
  const { deps } = fakePc({ snap: null });
  const report = await runChecks(deps);
  assert.equal(deps.env.PATH, 'C:\\stale');
  assert.equal(report.pathSource, 'inherited');
  assert.equal(statusOf(report, 'env').status, 'error');
});

test('a Path key in another letter case is replaced, not doubled', async () => {
  const { deps } = fakePc();
  delete deps.env.PATH;
  deps.env.Path = 'C:\\stale';
  await refreshEnginePath(deps);
  assert.equal(deps.env.PATH, undefined);
  assert.match(deps.env.Path, /^C:\\Windows\\System32;/);
});

test('a known folder finds a program that is not on PATH, and that is reported', async () => {
  const { deps } = fakePc({
    files: [`${BIN}\\uv.exe`, `${BIN}\\uvx.exe`],
    snap: snapshot({ machinePath: 'C:\\Windows\\System32', userPath: '' }),
    answers: {
      uv: () => ok('uv 0.9.1 (abc 2026-01-01)\n'),
      uvx: () => ok('uvx 0.9.1\n'),
    },
  });
  const uv = statusOf(await runChecks(deps), 'uv');
  assert.equal(uv.status, 'installed');
  assert.equal(uv.foundVersion, '0.9.1');
  assert.equal(uv.notOnPath, true);
});

test('uv needs both uv and uvx', async () => {
  const { deps } = fakePc({
    files: [`${BIN}\\uv.exe`],
    answers: { uv: () => ok('uv 0.9.1\n') },
  });
  assert.equal(statusOf(await runChecks(deps), 'uv').status, 'missing');
});

test('git counts when its file exists, in either place, even if the command fails', async () => {
  for (const file of [`${PROGRAMS}\\Git\\cmd\\git.exe`, `${LOCAL}\\Programs\\Git\\cmd\\git.exe`]) {
    const { deps } = fakePc({ files: [file], answers: { git: () => fail() } });
    assert.equal(statusOf(await runChecks(deps), 'git').status, 'installed', file);
    const hanging = fakePc({ files: [file], answers: { git: () => timedOut() } });
    assert.equal(statusOf(await runChecks(hanging.deps), 'git').status, 'installed', file);
  }
});

test('node: any 22 or newer is fine although the newest LTS is what installs; older is 버전 다름', async () => {
  const check = async (version) => {
    const { deps } = fakePc({
      files: [`${PROGRAMS}\\nodejs\\node.exe`],
      answers: { node: () => ok(`${version}\n`) },
    });
    return statusOf(await runChecks(deps), 'node');
  };
  const current = await check('v24.15.0');
  assert.equal(current.status, 'installed');
  assert.equal(current.foundVersion, '24.15.0');
  assert.equal(current.pinnedVersion, 'latest');
  assert.equal((await check('v22.1.0')).status, 'installed');
  assert.equal((await check('v26.13.1')).status, 'installed');
  const older = await check('v20.18.0');
  assert.equal(older.status, 'version-mismatch');
  assert.equal(older.foundVersion, '20.18.0');
});

test('python is asked for 3.13 exactly; the pip item runs through it and reports what is absent', async () => {
  const { deps, calls } = fakePc({
    files: ['C:\\Windows\\py.exe'],
    answers: {
      py: (args) =>
        args.includes('--version')
          ? ok('Python 3.13.5\r\n')
          : ok(
              'Name: Pillow\nName: openpyxl\nName: PyMuPDF\nName: python_dotenv\n' +
                'Name: rhino3dm\nVersion: 8\n---\nName: trimesh\nVersion: 4\n',
            ),
    },
  });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'python').status, 'installed');
  assert.equal(statusOf(report, 'python').foundVersion, '3.13.5');
  // One `pip show` asks for every package at once.
  const shows = calls.filter((call) => call.args[0] === '-3.13' && call.args.includes('show'));
  assert.equal(shows.length, 1);
  assert.ok(shows[0].args.includes('openpyxl') && shows[0].args.includes('trimesh'));
  // Letter case and - or _ do not matter, as on PyPI.
  assert.deepEqual(statusOf(report, 'py-packages').missingPackages, [
    'pypdf',
    'pdfplumber',
    'numpy',
    'requests',
    'beautifulsoup4',
    'pyshp',
    'pyproj',
    'shapely',
    'rtree',
  ]);
});

test('without Python 3.13 the pip items start nothing and count every package as absent', async () => {
  const { deps, calls } = fakePc({
    files: ['C:\\Windows\\py.exe'],
    answers: { py: () => fail('No suitable Python runtime found') },
  });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'python').status, 'missing');
  assert.equal(statusOf(report, 'py-packages').missingPackages.length, 15);
  assert.equal(calls.filter((call) => call.args.includes('show')).length, 0);
});

test('claude and codex are installed by the file; the version is extra', async () => {
  const { deps } = fakePc({
    answers: { claude: () => ok('2.1.5 (Claude Code)\n'), codex: () => timedOut() },
  });
  deps.executable = (provider) =>
    provider === 'claude-cli' ? 'C:\\c\\claude.exe' : 'C:\\c\\codex.exe';
  // No registered MCP servers in this test.
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'claude').status, 'installed');
  assert.equal(statusOf(report, 'claude').foundVersion, '2.1.5');
  assert.equal(statusOf(report, 'codex').status, 'installed');
  assert.equal(statusOf(report, 'codex').foundVersion, undefined);
});

test('env holds three parts, each reported', async () => {
  const run = async (snap) => {
    const { deps } = fakePc({ snap });
    return statusOf(await runChecks(deps), 'env');
  };
  assert.equal((await run(snapshot())).status, 'installed');
  const parts = (result) => Object.fromEntries(result.parts.map((part) => [part.id, part.ok]));
  const undefinedPolicy = await run(
    snapshot({
      executionPolicy: { CurrentUser: 'Undefined' },
      pythonUtf8: null,
      userPath: 'C:\\x',
    }),
  );
  assert.equal(undefinedPolicy.status, 'missing');
  assert.deepEqual(parts(undefinedPolicy), {
    'execution-policy': false,
    'user-path': false,
    'python-utf8': false,
  });
  assert.equal(
    parts(await run(snapshot({ executionPolicy: { CurrentUser: 'Restricted' } })))[
      'execution-policy'
    ],
    false,
  );
  // The user PATH may hold the folder with another case or a trailing backslash.
  assert.equal(
    parts(await run(snapshot({ userPath: `${BIN.toUpperCase()}\\` })))['user-path'],
    true,
  );
});

test('a group policy that blocks scripts wins over CurrentUser, and the user is told', async () => {
  const { deps } = fakePc({
    snap: snapshot({
      executionPolicy: { MachinePolicy: 'Restricted', CurrentUser: 'RemoteSigned' },
    }),
  });
  const env = statusOf(await runChecks(deps), 'env');
  assert.equal(env.status, 'missing');
  assert.match(env.message, /정책/);
});

test('Rhino plugins take any version, the newest first', async () => {
  const root = `${APPDATA}\\McNeel\\Rhinoceros\\packages\\8.0`;
  const { deps } = fakePc({
    folders: {
      [`${root}\\rhinomcp`]: ['0.4.1.1', '0.10.0', 'notes'],
      [`${root}\\cordyceps`]: ['1.4.0', '1.10.0', 'notes'],
    },
    files: [`${root}\\cordyceps\\1.10.0\\Cordyceps.gha`],
  });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'rhinomcp-plugin').status, 'installed');
  assert.equal(statusOf(report, 'rhinomcp-plugin').foundVersion, '0.10.0');
  const none = fakePc({ folders: { [`${root}\\rhinomcp`]: ['notes'] } });
  assert.equal(statusOf(await runChecks(none.deps), 'rhinomcp-plugin').status, 'missing');
  assert.equal(statusOf(report, 'cordyceps-plugin').status, 'installed');
  assert.equal(statusOf(report, 'cordyceps-plugin').foundVersion, '1.10.0');
});

test('Cordyceps needs its .gha in the newest folder', async () => {
  const root = `${APPDATA}\\McNeel\\Rhinoceros\\packages\\8.0\\cordyceps`;
  const folders = { [root]: ['1.5.0'] };
  const yes = fakePc({ folders, files: [`${root}\\1.5.0\\Cordyceps.gha`] });
  assert.equal(statusOf(await runChecks(yes.deps), 'cordyceps-plugin').status, 'installed');
  const no = fakePc({ folders });
  assert.equal(statusOf(await runChecks(no.deps), 'cordyceps-plugin').status, 'missing');
});

test('the Rhino check only looks at a file and never starts Rhino', async () => {
  const { deps, calls } = fakePc({ files: [`${PROGRAMS}\\Rhino 8\\System\\Rhino.exe`] });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'rhino').status, 'installed');
  assert.equal(statusOf(report, 'rhinomcp-plugin').waitingFor, undefined);
  assert.ok(!calls.some((call) => /rhino|yak/i.test(call.program)));
});

const LAUNCHER = `${LOCAL}\\AccountSwitch\\mcp\\rhinomcp-launch.py`;
const RHINO = (over = {}) => ({
  type: 'stdio',
  command: 'uv',
  args: ['run', '--no-project', '--quiet', LAUNCHER],
  env: { RHINO_MCP_HOST: '127.0.0.1' },
  ...over,
});
const CORDYCEPS = { type: 'http', url: 'http://127.0.0.1:26929/mcp' };
const BLENDER = (...args) => ({
  type: 'stdio',
  command: 'uvx',
  args,
  env: { DISABLE_TELEMETRY: 'true' },
});

function mcpPc(config, codex) {
  const pc = fakePc({
    contents: {
      ...(config === undefined ? {} : { [CLAUDE_CONFIG]: config }),
      ...(codex === undefined ? {} : { [`${HOME}\\.codex\\config.toml`]: codex }),
    },
    answers: { claude: () => ok('2.1.5'), codex: () => ok('codex-cli 0.170.0') },
  });
  pc.deps.executable = (provider) =>
    provider === 'claude-cli'
      ? 'C:\\c\\claude.exe'
      : codex === undefined
        ? undefined
        : 'C:\\c\\codex.cmd';
  return pc;
}
const shared = async (config, codex) =>
  statusOf(await runChecks(mcpPc(config, codex).deps), 'shared-mcp');

test('connections of an earlier version are found inside the lock; nothing starts, nothing leaks', async () => {
  const pc = mcpPc(
    mcpConfig({
      rhino: RHINO(),
      cordyceps: CORDYCEPS,
      blender: BLENDER('--with', 'mcp==1.30.0', 'blender-mcp@1.5.5'),
      cad: uvx('cad'),
    }),
  );
  let inLock = 0;
  const seenInLock = [];
  const { readFile } = pc.deps;
  pc.deps.readFile = (path) => {
    if (path === CLAUDE_CONFIG) seenInLock.push(inLock);
    return readFile(path);
  };
  pc.deps.exclusive = async (task) => {
    inLock++;
    try {
      return await task();
    } finally {
      inLock--;
    }
  };
  const report = await runChecks(pc.deps);
  const found = statusOf(report, 'shared-mcp');
  assert.equal(found.status, 'version-mismatch');
  assert.equal(
    found.message,
    '지우면 연결 파일이 없는 프로젝트에서 Rhino·Grasshopper·Blender 연결이 끊겨요.',
  );
  assert.deepEqual(seenInLock, [1]);
  // `claude mcp get` would start the server, and uvx could download it.
  assert.equal(pc.calls.filter((call) => call.args[0] === 'mcp').length, 0);
  assert.equal(pc.calls.filter((call) => /uvx/i.test(call.program)).length, 0);
  assert.doesNotMatch(JSON.stringify(report), new RegExp(SECRET));
});

test('only an entry that is wholly what a released version wrote counts', async () => {
  const status = async (servers) => (await shared(mcpConfig(servers))).status;
  const env = { RHINO_MCP_HOST: '127.0.0.1' };
  for (const servers of [
    { rhino: RHINO() },
    { rhino: RHINO({ type: undefined }) },
    { rhino: RHINO({ args: ['run', '--no-project', '--quiet', LAUNCHER.replaceAll('\\', '/')] }) },
    { rhino: { type: 'stdio', command: 'uvx', args: ['rhinomcp'], env } },
    { rhino: { type: 'stdio', command: 'uvx', args: ['rhinomcp@0.4.1.1'], env } },
    { blender: BLENDER('blender-mcp@1.5.5') },
    { cordyceps: CORDYCEPS },
  ])
    assert.equal(await status(servers), 'version-mismatch', JSON.stringify(servers));
  for (const servers of [
    {},
    { rhino: RHINO({ env: { ...env, TOKEN: SECRET } }) },
    { rhino: RHINO({ env: undefined }) },
    { rhino: RHINO({ env: { RHINO_MCP_HOST: '10.0.0.5' } }) },
    { rhino: RHINO({ timeout: 600000 }) },
    { rhino: RHINO({ command: 'C:\\mine\\uv.exe' }) },
    { rhino: RHINO({ args: ['run', '--no-project', '--quiet', 'C:\\x.py'] }) },
    { rhino: { type: 'stdio', command: 'uvx', args: ['rhinomcp@0.3.0'], env } },
    { blender: { ...BLENDER('blender-mcp@1.5.5'), env: {} } },
    { blender: BLENDER('--with', 'mcp==1.30.0', 'blender-mcp') },
    { cordyceps: http('http://127.0.0.1:26929/mcp') },
    { cordyceps: { type: 'http', url: 'http://127.0.0.1:1/mcp' } },
    { zwcad: RHINO() },
    // No released version wrote this one: the user registered it (#8), so 정리 leaves it.
    { zwcad: { type: 'stdio', command: 'uvx', args: ['zwcad-mcp@1.2.1'], env: {} } },
  ])
    assert.equal(await status(servers), 'installed', JSON.stringify(servers));
  // Another scope, no file, and a file nobody can read.
  const local = JSON.stringify({ projects: { 'C:/work': { mcpServers: { rhino: RHINO() } } } });
  assert.equal((await shared(local)).status, 'installed');
  assert.equal((await shared(undefined)).status, 'installed');
  assert.equal((await shared('{ not json')).status, 'error');
});

test("Codex CLI's tables are read the same way, in both string forms, and never with extras", async () => {
  const rhino = (path, more = '') =>
    `model = "x"\n[mcp_servers.rhino]\ncommand = "uv"\nargs = ["run", "--no-project", "--quiet", ${path}]\n${more}\n[mcp_servers.rhino.env]\nRHINO_MCP_HOST = "127.0.0.1"\n\n# about tui\n[tui]\na = 1\n`;
  const status = async (text) => (await shared(undefined, text)).status;
  assert.equal(await status(rhino(`'${LAUNCHER}'`)), 'version-mismatch');
  assert.equal(await status(rhino(JSON.stringify(LAUNCHER))), 'version-mismatch');
  assert.equal(await status(rhino(`'${LAUNCHER}'`).replaceAll('\n', '\r\n')), 'version-mismatch');
  assert.equal(
    await status('[mcp_servers.cordyceps]\nurl = "http://127.0.0.1:26929/mcp"\n'),
    'version-mismatch',
  );
  for (const text of [
    rhino("'C:\\x.py'"),
    rhino(`'${LAUNCHER}'`, 'startup_timeout_sec = 30\n'),
    `${rhino(`'${LAUNCHER}'`)}[mcp_servers.rhino.tools.run_command]\napproval_mode = "approve"\n`,
    rhino(`'${LAUNCHER}'`).replace('"127.0.0.1"', '"10.0.0.5"'),
    '[mcp_servers.cordyceps]\nurl = "http://127.0.0.1:1/mcp"\n',
    '[mcp_servers.zwcad]\ncommand = "uvx"\nargs = ["zwcad-mcp@1.2.1"]\n',
    '[[mcp_servers.rhino]]\ncommand = "uv"\n',
    'not toml at all',
  ])
    assert.equal(await status(text), 'installed', text);
});

// --- Projects that lean on the user's Codex entry (#250)

const CODEX_RHINO = `[mcp_servers.rhino]\ncommand = "uv"\nargs = ["run", "--no-project", "--quiet", '${LAUNCHER}']\n\n[mcp_servers.rhino.env]\nRHINO_MCP_HOST = "127.0.0.1"\n\n`;
const CODEX_CORDYCEPS = '[mcp_servers.cordyceps]\nurl = "http://127.0.0.1:26929/mcp"\n\n';
const ENV_ONLY = '[mcp_servers.rhino.env]\nRHINO_MCP_HOST = "127.0.0.1"\n';
const trust = (folder, level = 'trusted') => `[projects.'${folder}']\ntrust_level = "${level}"\n\n`;

/** The row for a Codex file and the project files by folder. */
async function leaning(codex, projects = {}, change = () => {}) {
  const pc = mcpPc(undefined, codex);
  const files = new Map(
    Object.entries(projects).map(([folder, text]) => [
      win32.join(folder, '.codex', 'config.toml'),
      text,
    ]),
  );
  pc.deps.readFileLater = async (path) => {
    if (!files.has(path)) throw new Error('ENOENT');
    return Buffer.from(files.get(path));
  };
  change(pc.deps);
  return statusOf(await runChecks(pc.deps), 'shared-mcp');
}

test('a project that names a server without its command is named, entry there or gone', async () => {
  const there = await leaning(CODEX_RHINO + CODEX_CORDYCEPS + trust('D:\\a'), {
    'D:\\a': ENV_ONLY,
  });
  assert.equal(there.status, 'version-mismatch');
  // Rhino stays for that project, so only Grasshopper can go.
  assert.equal(
    there.message,
    '공통 연결이 없으면 Codex CLI가 열리지 않는 프로젝트가 있어요: D:\\a. 그 프로젝트의 Claude Code에서 "라이노 연결해줘"라고 하세요. 지우면 연결 파일이 없는 프로젝트에서 Grasshopper 연결이 끊겨요.',
  );
  assert.equal(there.projectsFirst, undefined);
  for (const entry of [CODEX_RHINO, '']) {
    const only = await leaning(entry + trust('D:\\a'), { 'D:\\a': ENV_ONLY });
    assert.deepEqual([only.status, only.projectsFirst], ['version-mismatch', true]);
    assert.match(only.message, /D:\\a\..*라이노 연결해줘/);
    assert.doesNotMatch(only.message, /지우면/);
  }
  const alone = await leaning(trust('D:\\a'), { 'D:\\a': ENV_ONLY }, (deps) => {
    deps.executable = (provider) => (provider === 'codex-cli' ? 'C:\\c\\codex.cmd' : undefined);
  });
  assert.match(alone.message, /다른 폴더의 Codex에서/);
});

test('every way to name a server without its command counts, and a whole one does not', async () => {
  const status = async (text, codex = trust('D:\\a')) =>
    (await leaning(codex, { 'D:\\a': text })).status;
  for (const text of [
    ENV_ONLY,
    `\uFEFF# mine\r\n${ENV_ONLY.replaceAll('\n', '\r\n')}`,
    '[mcp_servers.rhino]\n# command = "uv"\n',
    '[mcp_servers.rhino]\nenabled = false\n',
    '[mcp_servers."rhino".tools.run_command]\napproval_mode = "approve"\n',
    '[mcp_servers]\nrhino = { env = { A = "1" } }\n',
    'mcp_servers.blender.env.A = "1"\n',
  ])
    assert.equal(await status(text), 'version-mismatch', text);
  for (const text of [
    '',
    'model = "x"\n[mcp_servers.other.env]\nA = "1"\n',
    `[mcp_servers.rhino]\ncommand = "mine"\n\n${ENV_ONLY}`,
    '[mcp_servers.cordyceps]\nurl = "http://127.0.0.1:26929/mcp"\n',
    '[mcp_servers]\nrhino = { command = "mine" }\n',
  ])
    assert.equal(await status(text), 'installed', text);
  // The user's own entry gives the command and is never removed; an untrusted file is not read.
  const own = '[mcp_servers.rhino]\ncommand = "mine"\n\n';
  assert.equal(await status(ENV_ONLY, own + trust('D:\\a')), 'installed');
  assert.equal(await status(ENV_ONLY, trust('D:\\a', 'untrusted')), 'installed');
});

test('several projects, in each spelling of a path; one gone or unreadable stops nothing', async () => {
  const folders = ['D:\\a b', 'D:\\[c].d', '\\\\server\\share\\e'];
  const codex =
    trust('D:\\gone') +
    trust(folders[0]) +
    `[projects.${JSON.stringify(folders[1])}]\ntrust_level = "trusted"\n` +
    trust(folders[0].toLowerCase()) +
    trust(HOME) +
    `[projects]\n${JSON.stringify(folders[2])} = { trust_level = "trusted" }\n`;
  const files = Object.fromEntries([...folders, HOME].map((folder) => [folder, ENV_ONLY]));
  const found = await leaning(codex, files);
  assert.ok(found.message.includes(`있어요: ${folders.join(', ')}. 그`), found.message);
  assert.equal((await leaning(trust('D:\\gone'))).status, 'installed');

  const many = Array.from({ length: 7 }, (_, index) => `D:\\p${index}`);
  const long = await leaning(
    many.map((folder) => trust(folder)).join(''),
    Object.fromEntries(many.map((folder) => [folder, ENV_ONLY])),
  );
  assert.match(long.message, /D:\\p4 외 2곳\. 그/);
});

test('a drive that never answers holds up neither the check nor the other drives', async () => {
  const codex = trust('Q:\\slow') + trust('Q:\\next') + trust('D:\\a');
  const asked = [];
  let answer;
  const slow = (deps) => {
    const read = deps.readFileLater;
    deps.timeouts = { ...DEFAULT_TIMEOUTS, projectsMs: 30 };
    deps.readFileLater = (path) => {
      asked.push(path);
      return path.startsWith('Q:') ? new Promise((resolve) => (answer = resolve)) : read(path);
    };
  };
  const files = { 'D:\\a': ENV_ONLY };
  assert.match((await leaning(codex, files, slow)).message, /있어요: D:\\a\. /);
  // The second folder there is not asked, and neither is the drive in the next check.
  assert.match((await leaning(codex, files, slow)).message, /있어요: D:\\a\. /);
  assert.equal(asked.filter((path) => path.startsWith('Q:')).length, 1);
  answer(undefined);
  await new Promise((resolve) => setImmediate(resolve));
  const back = { ...files, 'Q:\\next': ENV_ONLY };
  assert.match((await leaning(codex, back)).message, /있어요: Q:\\next, D:\\a\. /);
});

test('without Claude Code and Codex CLI the files are not read and no lock is taken', async () => {
  const { deps } = fakePc({ contents: { [CLAUDE_CONFIG]: mcpConfig({ rhino: RHINO() }) } });
  let locked = 0;
  deps.exclusive = (task) => {
    locked++;
    return task();
  };
  assert.equal(statusOf(await runChecks(deps), 'shared-mcp').status, 'installed');
  assert.equal(locked, 0);
});

test('a lock that never frees gives a timeout; a task that starts later reads nothing', async () => {
  const pc = mcpPc(mcpConfig({ rhino: RHINO() }));
  const late = [];
  pc.deps.exclusive = (task) =>
    new Promise((resolve) => {
      late.push(() => task().then(resolve));
    });
  pc.deps.timeouts = { ...DEFAULT_TIMEOUTS, mcpLockWaitMs: 5 };
  let reads = 0;
  const { readFile } = pc.deps;
  pc.deps.readFile = (path) => {
    if (path === CLAUDE_CONFIG) reads++;
    return readFile(path);
  };
  const report = await runChecks(pc.deps);
  assert.equal(statusOf(report, 'shared-mcp').status, 'timeout');
  assert.match(statusOf(report, 'shared-mcp').message, /계정 전환/);
  await Promise.all(late.map((start) => start()));
  assert.equal(reads, 0);
});

test('any Blender from 3.0 on counts; it runs only from its known folder, only --version', async () => {
  const root = `${PROGRAMS}\\Blender Foundation`;
  const check = async (folder, stdout) => {
    const pc = fakePc({
      files: [`${root}\\${folder}\\blender.exe`],
      folders: { [root]: [folder, 'Blender 3.0', 'other'] },
      answers: { blender: () => stdout },
    });
    return { result: statusOf(await runChecks(pc.deps), 'blender'), calls: pc.calls };
  };
  const right = await check('Blender 5.2', ok('Blender 5.2.3 LTS\n\tbuild date: 2026\n'));
  assert.equal(right.result.status, 'installed');
  assert.equal(right.result.foundVersion, '5.2.3');
  const calls = right.calls.filter((call) => /blender/i.test(call.program));
  assert.deepEqual(
    calls.map((call) => [call.program, call.args]),
    [[`${root}\\Blender 5.2\\blender.exe`, ['--version']]],
  );
  const patch = await check('Blender 5.2', ok('Blender 5.2.1\n'));
  assert.equal(patch.result.status, 'installed');
  assert.equal(patch.result.foundVersion, '5.2.1');
  const older = await check('Blender 4.5', ok('Blender 4.5.2\n'));
  assert.equal(older.result.status, 'installed');
  assert.equal(older.result.foundVersion, '4.5.2');
  const ancient = await check('Blender 2.93', ok('Blender 2.93.18\n'));
  assert.equal(ancient.result.status, 'version-mismatch');
  const hanging = await check('Blender 5.2', timedOut());
  assert.equal(hanging.result.status, 'timeout');
  assert.equal(hanging.result.foundVersion, '5.2');
  const odd = await check('Blender 5.2', ok('no version here'));
  assert.equal(odd.result.status, 'error');
});

test('Blender on PATH alone is not used, and the newest folder is the one that counts', async () => {
  const root = `${PROGRAMS}\\Blender Foundation`;
  const onPath = fakePc({ files: ['C:\\Tools\\blender.exe'] });
  assert.equal(statusOf(await runChecks(onPath.deps), 'blender').status, 'missing');
  assert.equal(onPath.calls.filter((call) => /blender/i.test(call.program)).length, 0);
  const many = fakePc({
    files: [`${root}\\Blender 5.2\\blender.exe`, `${root}\\Blender 5.3\\blender.exe`],
    folders: { [root]: ['Blender 5.2', 'Blender 5.3', 'Blender 5.10'] },
    answers: { blender: () => ok('Blender 5.3.1\n') },
  });
  await runChecks(many.deps);
  // 5.10 is a folder without its program, a leftover of an uninstall.
  assert.deepEqual(
    many.calls.filter((call) => /blender/i.test(call.program)).map((call) => call.program),
    [`${root}\\Blender 5.3\\blender.exe`],
  );
});

const BLENDER_52 = `${PROGRAMS}\\Blender Foundation\\Blender 5.2\\blender.exe`;
const BLENDER_52_FOLDER = { [`${PROGRAMS}\\Blender Foundation`]: ['Blender 5.2'] };

test('the blender add-on needs the file and the module listed in user prefs', async () => {
  const user = `${APPDATA}\\Blender Foundation\\Blender\\5.2`;
  const file = `${user}\\scripts\\addons\\blender_mcp_addon.py`;
  const prefs = `${user}\\config\\userpref.blend`;
  const enabled = 'BLENDER17-01v050....blender_mcp_addon\0\0\0';
  const check = async (files, contents) => {
    const { deps, calls } = fakePc({
      files: [...files, BLENDER_52],
      folders: BLENDER_52_FOLDER,
      contents,
    });
    const result = statusOf(await runChecks(deps), 'blender-mcp-addon');
    assert.ok(!calls.some((call) => call.args.includes('--python-expr')));
    return result;
  };
  assert.equal((await check([file], { [prefs]: enabled })).status, 'installed');
  const off = await check([file], { [prefs]: 'BLENDER17-01v050....cycles\0' });
  assert.equal(off.status, 'missing');
  assert.deepEqual(
    off.parts.map((part) => part.ok),
    [true, false],
  );
  assert.equal((await check([], { [prefs]: enabled })).status, 'missing');
  assert.equal((await check([file], {})).status, 'missing');
  assert.equal((await check([file], { [prefs]: '\x28\xb5\x2f\xfdcompressed' })).status, 'error');
  // An earlier release gives its place to ours; ours, changed or newer, is left alone (#26).
  const release = async (text) => {
    const result = await check([file], { [prefs]: enabled, [file]: text });
    return [result.status, result.parts.find((part) => part.id === 'current')?.ok];
  };
  const says = (version, protocol) =>
    `bl_info = {\n    "name": "x",\n    "version": (${version}),\n}\n${protocol ? `ADDON_PROTOCOL_VERSION = ${protocol}\n` : ''}`;
  assert.deepEqual(await release(says('1, 2')), ['missing', false]);
  assert.deepEqual(await release(says('2, 4', 18)), ['missing', false]);
  for (const text of [says('2, 4', 19), says('2, 4, 1', 19), says('2, 10', 25), '# mine\n'])
    assert.deepEqual(await release(text), ['installed', undefined], text);
});

test('the blender start script counts only with the current text, in any line endings', async () => {
  const file = `${APPDATA}\\Blender Foundation\\Blender\\5.2\\scripts\\startup\\accountswitch_blender_mcp.py`;
  const script = blenderStartupScript('blender_mcp_addon');
  const check = async (contents) => {
    const { deps } = fakePc({ files: [BLENDER_52], folders: BLENDER_52_FOLDER, contents });
    const result = statusOf(await runChecks(deps), 'blender-mcp-start');
    return result.status;
  };
  assert.equal(await check({ [file]: script }), 'installed');
  assert.equal(await check({ [file]: script.replace(/\n/g, '\r\n') }), 'installed');
  assert.equal(
    await check({ [file]: script.replace('first_interval=1.0', 'first_interval=5.0') }),
    'missing',
  );
  assert.equal(await check({}), 'missing');
});

const options = (inner) =>
  `<settings><settings><child key="Options">${inner}</child></settings></settings>`;

test('rhino-settings reports its parts, from files only', async () => {
  const settings = `${APPDATA}\\McNeel\\Rhinoceros\\8.0\\settings\\settings-Scheme__Default.xml`;
  const note = `${HOME}\\.claude\\CLAUDE.md`;
  const parts = (result) => Object.fromEntries(result.parts.map((part) => [part.id, part.ok]));
  const off = fakePc({
    contents: {
      [settings]: options(
        '<child key="FileSettings"><entry key="EnableFileLockingOpenWarning">False</entry></child>' +
          '<child key="Command Use Counts"><entry key="f0b5b632.mcpstart">2</entry></child>',
      ),
    },
  });
  off.deps.executable = () => 'C:\\c\\cli.exe';
  const none = statusOf(await runChecks(off.deps), 'rhino-settings');
  assert.equal(none.status, 'missing');
  assert.deepEqual(parts(none), {
    'read-only-warning': false,
    'startup-command': false,
    'tray-close': false,
    'role-note': false,
    'codex-role-note': false,
  });
  // Set up before ADR-013: mcpstart alone leaves the tray holding the file, so part 5 is open.
  const before = fakePc({
    contents: {
      [settings]: options(
        '<child key="General"><entry key="StartupCommands">_mcpstart</entry></child>',
      ),
    },
  });
  before.deps.executable = () => undefined;
  const older = statusOf(await runChecks(before.deps), 'rhino-settings');
  assert.equal(older.status, 'missing');
  assert.equal(parts(older)['startup-command'], true);
  assert.equal(parts(older)['tray-close'], false);
  const on = fakePc({
    contents: {
      // As Rhino saves it: no warning entry, since on is its default. Rhino may write the quotes
      // of the script as entities; that still counts.
      [settings]: options(
        `<child key="General"><entry key="StartupCommands">_mcpstart ${CLOSE_TRAY_COMMAND.replaceAll("'", '&apos;')}</entry></child>`,
      ),
      // The current text counts with any line endings; an older text would be written again.
      [note]: `mine\r\n<!-- accountswitch:start -->\r\n${roleNote().replaceAll('\n', '\r\n')}\r\n<!-- accountswitch:end -->\r\n`,
    },
  });
  assert.equal(statusOf(await runChecks(on.deps), 'rhino-settings').status, 'installed');
  assert.equal(on.calls.length, 1, 'only the registry read');
  on.deps.executable = (provider) => (provider === 'claude-cli' ? 'C:/c/claude.exe' : undefined);
  assert.equal(statusOf(await runChecks(on.deps), 'rhino-settings').status, 'installed');
  // With Codex CLI there too, its own file counts.
  on.deps.executable = () => 'C:\\c\\cli.exe';
  const both = statusOf(await runChecks(on.deps), 'rhino-settings');
  assert.equal(both.status, 'missing');
  assert.equal(parts(both)['role-note'], true);
  assert.equal(parts(both)['codex-role-note'], false);
});

test('a hanging command gives timeout for that item and the rest still answer', async () => {
  const { deps } = fakePc({
    files: [`${PROGRAMS}\\nodejs\\node.exe`, 'C:\\Windows\\py.exe'],
    answers: { node: () => timedOut(), py: () => ok('Python 3.13.5\n') },
  });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'node').status, 'timeout');
  assert.match(statusOf(report, 'node').message, /다시 확인/);
  assert.equal(statusOf(report, 'python').status, 'installed');
});

test('a check that throws becomes an error for that item only', async () => {
  const { deps } = fakePc({
    files: [`${PROGRAMS}\\nodejs\\node.exe`],
    answers: {
      node: () => {
        throw new Error('boom');
      },
    },
  });
  const report = await runChecks(deps);
  assert.equal(statusOf(report, 'node').status, 'error');
  assert.equal(statusOf(report, 'uv').status, 'missing');
});

test('commands run at the same time, but no more than the limit', async () => {
  const { deps } = fakePc({
    files: [
      'C:\\Windows\\py.exe',
      `${PROGRAMS}\\nodejs\\node.exe`,
      `${BIN}\\uv.exe`,
      `${BIN}\\uvx.exe`,
      `${PROGRAMS}\\Git\\cmd\\git.exe`,
    ],
  });
  let active = 0;
  let most = 0;
  deps.concurrency = 2;
  deps.run = async ({ program }) => {
    if (/powershell/.test(program)) return ok(JSON.stringify(snapshot()));
    active++;
    most = Math.max(most, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return ok('');
  };
  await runChecks(deps);
  assert.equal(most, 2);
});

test('on macOS only its own items are checked, and nothing of Windows runs', async () => {
  const { deps, calls } = fakePc();
  deps.platform = 'darwin';
  const report = await runChecks(deps);
  assert.equal(report.supported, true);
  assert.equal(report.pathSource, 'none');
  const ids = report.results.map((result) => result.id);
  assert.ok(ids.includes('git') && ids.includes('ai-settings'));
  assert.equal(
    ids.some((id) => /rhino|blender|cordyceps/.test(id)),
    false,
  );
  // No PowerShell and no registry: the only command is Apple's own, asking where its tools are.
  assert.deepEqual(
    calls.map((call) => call.program),
    ['/usr/bin/xcode-select'],
  );
});

test('elsewhere than Windows and macOS nothing runs and every item says unsupported', async () => {
  const { deps, calls } = fakePc();
  deps.platform = 'linux';
  const report = await runChecks(deps);
  assert.equal(report.supported, false);
  assert.equal(report.platform, 'linux');
  assert.equal(report.pathSource, 'none');
  assert.equal(calls.length, 0);
  assert.equal(deps.env.PATH, 'C:\\stale');
  assert.ok(report.results.every((result) => result.status === 'unsupported'));
});

test('versionMatches knows latest, a series, and an exact version', () => {
  assert.equal(versionMatches('latest', '1.2.3'), true);
  assert.equal(versionMatches(null, '1.2.3'), true);
  assert.equal(versionMatches('24.x', '24.15.0'), true);
  assert.equal(versionMatches('24.x', '241.0.0'), false);
  assert.equal(versionMatches('3.13.x', '3.13.5'), true);
  assert.equal(versionMatches('5.2.3', '5.2.3'), true);
  assert.equal(versionMatches('5.2.3', '5.2.30'), false);
});

test('blendListsModule reads plain .blend bytes and admits what it cannot read', () => {
  assert.equal(blendListsModule(Buffer.from('BLENDER17..a\0'), 'a'), true);
  assert.equal(blendListsModule(Buffer.from('BLENDER17..ab\0'), 'a'), false);
  assert.equal(blendListsModule(Buffer.from('compressed a\0'), 'a'), undefined);
});

test('rebuildPath is machine then user, expanded, each folder once', () => {
  const env = { USERPROFILE: HOME };
  assert.equal(
    rebuildPath(
      { machinePath: 'C:\\A;;"C:\\Quoted";', userPath: 'c:\\a;%USERPROFILE%\\b' },
      env,
      HOME,
    ),
    `C:\\A;C:\\Quoted;${HOME}\\b`,
  );
  assert.equal(rebuildPath({ machinePath: null, userPath: '' }, env, HOME), undefined);
});

test('expandPath fills in known variables and leaves unknown ones', () => {
  const env = { appdata: 'D:\\Roam' };
  assert.equal(expandPath('%APPDATA%\\x', env, HOME), 'D:\\Roam\\x');
  assert.equal(expandPath('%LOCALAPPDATA%\\x', {}, HOME), `${LOCAL}\\x`);
  assert.equal(expandPath('%ProgramFiles%\\x', {}, HOME), `${PROGRAMS}\\x`);
  assert.equal(expandPath('%NOPE%\\x', {}, HOME), '%NOPE%\\x');
  assert.equal(expandPath('%DOCUMENTS%\\x', {}, HOME, 'E:\\Docs'), 'E:\\Docs\\x');
  assert.equal(expandPath('%DOCUMENTS%\\x', {}, HOME), `${HOME}\\Documents\\x`);
});

test('pathHasFolder ignores letter case and a trailing backslash', () => {
  assert.equal(pathHasFolder('C:\\A;C:\\B\\', 'c:\\b'), true);
  assert.equal(pathHasFolder('C:\\A', 'C:\\A\\sub'), false);
  assert.equal(pathHasFolder(null, 'C:\\A'), false);
});

const ZWCAD = (version) => `${PROGRAMS}\\ZWSOFT\\ZWCAD ${version}\\`;
const zwcad = async (
  installs,
  com,
  files = installs?.map(({ location }) => `${location}ZWCAD.exe`),
) => {
  const pc = fakePc({ files, snap: snapshot({ zwcadInstalls: installs, zwcadCom: com }) });
  const report = await runChecks(pc.deps);
  // Read from the registry answer alone: nothing is started, ZWCAD least of all.
  assert.deepEqual(
    pc.calls.filter((call) => /zwcad/i.test(win32.basename(call.program))),
    [],
  );
  return statusOf(report, 'zwcad');
};
const BACKUP = '저장할 때 백업(.bak)을 만들어요.';
const release = (version, backup = '1') => ({ version, location: ZWCAD(version), backup });
const starts = (version) => `${ZWCAD(version).toUpperCase()}ZWCAD.exe /Automation`;

test('ZWCAD: the release that COM starts is the one found', async () => {
  const found = await zwcad([release('2023')], starts('2023'));
  assert.deepEqual(
    [found.status, found.foundVersion, found.message],
    ['installed', '2023', BACKUP],
  );
  const two = await zwcad([release('2026', '0'), release('2023')], starts('2023'));
  assert.deepEqual([two.status, two.foundVersion, two.message], ['installed', '2023', BACKUP]);
});

test('ZWCAD: none, a leftover key, no COM, and an answer that cannot be read', async () => {
  assert.equal((await zwcad([], null)).status, 'missing');
  assert.equal((await zwcad([release('2023')], starts('2023'), [])).status, 'missing');
  const noCom = await zwcad([release('2023'), release('2026')], null);
  assert.deepEqual([noCom.status, noCom.foundVersion], ['version-mismatch', '2026']);
  assert.match(noCom.message, /Professional/);
  assert.equal((await zwcad(null, null, [])).status, 'error');
  const { deps } = fakePc({ snap: null });
  assert.equal(statusOf(await runChecks(deps), 'zwcad').status, 'error');
});

test('ZWCAD: a backup that is off in any profile, or not saved yet, is said and not changed', async () => {
  for (const [saved, said] of [
    ['0', /ISAVEBAK/],
    ['1,0', /ISAVEBAK/],
    ['', /읽지 못했어요/],
  ]) {
    const found = await zwcad([release('2023', saved)], starts('2023'));
    assert.equal(found.status, 'installed', saved);
    assert.match(found.message, said, saved);
  }
});
