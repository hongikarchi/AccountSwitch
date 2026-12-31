// Installs everything of the setup for real and looks whether it is there. ONLY on a computer that
// GitHub throws away afterwards: it first removes Git, Node and Python. The runs `installs-*` of
// .github/workflows/release.yml start it (docs/PLAN.md section 1); what is left for a person is in
// docs/install-trials.md.
//   node scripts/check-installs.mjs node|rust [--without-winget]
// `node` or `rust` is the engine that is asked, as built by `npm run build:exe`.
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openPage } from '../tests/helpers/engine/start-engine.mjs';

const { GITHUB_ACTIONS, RUNNER_ENVIRONMENT, GITHUB_STEP_SUMMARY } = process.env;
if (GITHUB_ACTIONS !== 'true' || RUNNER_ENVIRONMENT !== 'github-hosted') {
  console.error('Only on a computer of GitHub: this removes programs and installs others.');
  process.exit(1);
}
const [asked, option] = process.argv.slice(2);
assert.ok(['node', 'rust'].includes(asked), 'node or rust');
const withoutWinget = option === '--without-winget';
const mac = process.platform === 'darwin';
const home = homedir();
const program = { node: 'AccountSwitch-setup', rust: 'AccountSwitch-engine' }[asked];
const engineFile = fileURLToPath(
  new URL(`../release/engine/${program}${mac ? '' : '.exe'}`, import.meta.url),
);

/**
 * Items that need a person, a program nobody can install here, or something old to clean up. Fast
 * control is installed in a run of its own (`installControl`).
 */
const LEFT_OUT = /^(rhino|zwcad|shared-mcp$|retired-mcp$|.*-control$)/;
/** What ends another way than installed, because a person comes next. */
const NEEDS_USER = {
  'paseo-settings': 'PASEO_SETTINGS_OPEN',
  ...(withoutWinget ? { 'ego-lite': 'MANUAL' } : {}),
};
const ALREADY = '이미 설치됨';
/** In the environment of the engine, so of all it starts. The log must never show it. */
const CANARY = 'canary-of-check-installs';
const TOKENS = /\b(sk-[\w-]{8,}|gh[pousr]_\w{8,}|eyJ[\w-]{8,}\.[\w-]{8,}\.)/;

/** What a sign-in gives every program: nothing of GitHub's, and not the PATH of this script. */
const KEPT = mac
  ? /^(HOME|USER|LOGNAME|TMPDIR)$/
  : /^(system(root|drive)|windir|comspec|pathext|os|te?mp|user(name|domain|profile)|(local)?appdata|home(drive|path)|public|allusersprofile|computername|number_of_processors|processor_\w+|(common)?program(files|data|w6432).*)$/i;
const signedIn = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => KEPT.test(name))),
  ...(mac ? { SHELL: '/bin/zsh' } : {}),
};

const output = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 };
const powershell = (script) =>
  execFileSync(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { ...output, env: signedIn },
  ).trim();
/** PATH as a new terminal has it. */
const newPath = () =>
  mac
    ? execFileSync('/bin/zsh', ['-lic', 'echo $PATH'], { ...output, env: signedIn }).trim()
    : powershell(
        "('Machine', 'User' | % { [Environment]::GetEnvironmentVariable('Path', $_) }) -join ';'",
      );
/** What a command says in a new terminal, or undefined when it fails. */
function inNewShell(command) {
  try {
    const said = mac
      ? execFileSync('/bin/zsh', ['-lic', command], { ...output, env: signedIn })
      : execSync(command, { ...output, env: { ...signedIn, PATH: newPath() } });
    return said.trim();
  } catch {
    return undefined;
  }
}

/** The programs that run, as [number, number of the one that started it, name]. */
function running() {
  const lines = mac
    ? execFileSync('ps', ['-Axo', 'pid=,ppid=,comm='], output)
    : powershell(
        'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }',
      );
  return [...lines.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/gm)].map(([, id, by, name]) => [
    +id,
    +by,
    basename(name),
  ]);
}
/** Windows gives a number again, so a program can seem to have started itself: each counts once. */
function startedBy(id, all = running(), known = new Set([id])) {
  const own = all.filter(([one, by]) => by === id && !known.has(one));
  for (const [one] of own) known.add(one);
  return own.flatMap((one) => [one, ...startedBy(one[0], all, known)]);
}

// --- What is wrong, by item or by what was looked at. One row of the table each.

const rows = new Map();
const row = (name) =>
  rows.get(name) ?? rows.set(name, { before: '', after: '', seconds: '', wrong: [] }).get(name);
function expect(name, isRight, wrong) {
  if (!isRight) row(name).wrong.push(wrong);
}

// --- A computer without what the setup installs.

function takeAway() {
  if (mac) {
    const brewed = execFileSync('brew', ['list', '--formula', '-1'], output).split('\n');
    const ours = brewed.filter((name) => /^(gh|uv|node(@\d+)?|python@3\.13)$/.test(name));
    execFileSync('brew', ['unlink', ...ours], output);
    execSync('sudo rm -f /usr/local/bin/python3.13*', output);
    writeFileSync(join(home, '.zshrc'), '# A line of the person.\nexport EDITOR=nano\n');
    return;
  }
  powershell(String.raw`$ErrorActionPreference = 'Stop'
    Start-Process "$env:ProgramFiles\Git\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait
    $keys = 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node' | % { "$_\Microsoft\Windows\CurrentVersion\Uninstall\*" }
    Get-ItemProperty $keys | ? DisplayName -match '^(GitHub CLI|Node\.js|Python Launcher|Python 3\.13\..*)$' | % {
      Start-Process msiexec "/x $($_.PSChildName) /qn /norestart" -Wait }
    # What is left is of the runner's own making.
    'Git', 'nodejs', 'GitHub CLI' | % { Remove-Item "$env:ProgramFiles\$_" -Recurse -Force -ErrorAction SilentlyContinue }
    $path = [Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' |
      ? { $_ -notmatch '\\(Git|nodejs|GitHub CLI|npm)(\\|$)' }
    [Environment]::SetEnvironmentVariable('Path', ($path -join ';'), 'Machine')
    # The C and C++ runtime, which a fresh Windows does not have: what we ship has to start without it.
    # The bundles first, or winget says that it is there. All are read before one goes: it takes others along.
    (Get-ItemProperty $keys) | ? { $_.DisplayName -match '^Microsoft Visual C\+\+ .* Redistributable' -and $_.QuietUninstallString } | % {
      Start-Process cmd ('/c "' + $_.QuietUninstallString + ' /norestart"') -Wait }
    Get-ItemProperty $keys | ? { $_.DisplayName -match '^Microsoft Visual C\+\+ .* Runtime' -and $_.PSChildName -like '{*' } | % {
      Start-Process msiexec "/x $($_.PSChildName) /qn /norestart" -Wait }
    'vcruntime140', 'vcruntime140_1', 'msvcp140', 'msvcp140_1', 'msvcp140_2' | % { "$env:SystemRoot\System32\$_.dll" } |
      ? { Test-Path $_ } | % { Move-Item $_ "$_.away" }
    # As on a Windows for people, where nobody has set it.
    Remove-ItemProperty 'HKLM:\SOFTWARE\Microsoft\PowerShell\1\ShellIds\Microsoft.PowerShell' ExecutionPolicy`);
  if (withoutWinget)
    execSync(`del "${join(process.env.LOCALAPPDATA, 'Microsoft/WindowsApps/winget.exe')}"`);
}

// --- The engine, asked as the page asks it.

// A new connection for each question: looking around keeps this script busy for longer than the
// engine holds an unused one open, and the next question would go to a closed one.
const { fetch } = globalThis;
globalThis.fetch = (url, { headers, ...rest }) =>
  fetch(url, { ...rest, headers: { ...headers, Connection: 'close' } });

/** The longest that the engine took to say how far the run is, which is no work for it. */
let slowest = { ms: 0 };

async function startEngine(env = {}) {
  const data = mkdtempSync(join(tmpdir(), 'check-installs-'));
  const child = spawn(engineFile, ['--desktop'], {
    env: { ...signedIn, PATH: newPath(), TRY_INSTALLS: CANARY, ACCOUNTSWITCH_DATA: data, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ended = once(child, 'exit');
  const [line] = await once(createInterface({ input: child.stdout }), 'line');
  const launchUrl = line.replace(/^.*?: /, '');
  const page = await openPage({ url: new URL(launchUrl).origin, launchUrl });
  const ask = async (method, path, body) => {
    const [status, answer] = await page(method, `/api/v1/setup${path}`, body);
    assert.equal(status, 200, `${method} ${path}: ${JSON.stringify(answer)}`);
    return answer;
  };
  return {
    data,
    id: child.pid,
    ask,
    /** The state of each item by its name. */
    check: async () =>
      new Map((await ask('POST', '/check', {})).results.map((result) => [result.id, result])),
    close: () => {
      child.stdin.end();
      return ended;
    },
  };
}

/** Asks about the run every second until `isDone`. */
async function follow({ ask }, isDone, each = () => {}) {
  for (; ; await setTimeout(1000)) {
    const from = Date.now();
    const { run } = await ask('GET', '/run');
    const ms = Date.now() - from;
    if (ms > slowest.ms) slowest = { ms, at: run.items.findLast(({ startedAt }) => startedAt)?.id };
    if (isDone(run)) return run;
    await each(run);
  }
}
const isOver = ({ phase }) => phase === 'finished' || phase === 'cancelled';

/** One run from start to end. One that waits for a person goes on without the item that failed. */
async function install(engine, items, each) {
  await engine.ask('POST', '/run', { items, mode: 'auto' });
  const run = await follow(engine, isOver, async ({ phase, items: all }) => {
    each?.();
    const failed = all.findLast(({ status }) => status === 'failed');
    if (phase === 'waiting') await engine.ask('POST', '/run/skip', { item: failed.id });
  });
  return new Map(run.items.map((item) => [item.id, item]));
}

// --- Looking without the engine.

const app = (name, windows) =>
  mac
    ? join(home, 'Applications', `${name}.app`)
    : windows.replace(/%(.*?)%/g, (_, variable) => process.env[variable]);
const APPS = {
  paseo: app('Paseo', '%LOCALAPPDATA%\\Programs\\Paseo\\Paseo.exe'),
  'ego-lite': app('ego lite', '%ProgramFiles%\\Citro Labs\\ego lite\\Application\\ego.exe'),
  'design-system': app(
    'Design System',
    '%LOCALAPPDATA%\\DesignSystem.App\\current\\DesignSystem.exe',
  ),
  knowthings: app('', '%LOCALAPPDATA%\\KnowThings.Reader\\current\\KnowThings.exe'),
};
const python = mac ? 'python3.13' : 'py -3.13';
const MODULES =
  'openpyxl pypdf pdfplumber pymupdf PIL numpy requests bs4 dotenv shapefile pyproj shapely rtree rhino3dm trimesh';
const COMMANDS = {
  uv: 'uv --version && uvx --version',
  python: `${python} --version`,
  blender: `"${process.env.ProgramFiles}\\Blender Foundation\\Blender 5.3\\blender.exe" --version`,
};
const plugin = (name) => () => inNewShell('claude plugin list')?.includes(`${name}@`) && 'listed';
/** Loads each package, since one that is there can still miss a file of the system. */
function lookAtPackages() {
  const file = join(mkdtempSync(join(tmpdir(), 'check-installs-')), 'load.py');
  writeFileSync(
    file,
    `import importlib
for name in "${MODULES}".split():
    try:
        importlib.import_module(name)
    except Exception as error:
        print(name + ":", error)
`,
  );
  const said = inNewShell(`${python} "${file}"`);
  expect('py-packages', !said, said);
  return said !== undefined && 'tried';
}
const LOOKS = {
  'py-packages': lookAtPackages,
  figma: plugin('figma'),
  kordoc: plugin('kordoc'),
  env: () =>
    mac
      ? inNewShell('echo $PATH').split(':').includes(join(home, '.local/bin')) && 'on the PATH'
      : powershell(
          "[Environment]::GetEnvironmentVariable('PYTHONUTF8', 'User'); Get-ExecutionPolicy -Scope CurrentUser",
        ) === '1\r\nRemoteSigned' && 'set',
  'ai-settings': () => existsSync(join(home, '.claude', 'CLAUDE.md')) && 'there',
};
const look = (id) =>
  id in APPS
    ? existsSync(APPS[id]) && 'there'
    : (LOOKS[id]?.() ?? inNewShell(COMMANDS[id] ?? `${id} --version`));

const textOf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
/** Every connection that Claude Code and Codex CLI know. */
function connections() {
  const claude = JSON.parse(textOf(join(home, '.claude.json')) || '{}');
  const all = [claude, ...Object.values(claude.projects ?? {})];
  const codex = textOf(join(home, '.codex', 'config.toml')).match(/^\s*\[mcp_servers\..*$/gm);
  return [...all.flatMap(({ mcpServers }) => Object.keys(mcpServers ?? {})), ...(codex ?? [])];
}
/** The user's PATH with its %NAMES%, the kind of the value first. */
const userPath = () =>
  powershell(
    "$k = Get-Item HKCU:\\Environment; $k.GetValueKind('Path'); $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  ).split(/\r\n|;/);
const profile = join(home, '.zshrc');
const images = () => execSync("hdiutil info | grep '^image-path' || true", output);
/** What only a run that installs may change. */
const settings = () =>
  mac
    ? { profile: textOf(profile), at: statSync(profile).mtimeMs, images: images() }
    : { path: newPath(), user: userPath() };

// --- The trial.

/**
 * uv's own script gets an address that never answers. After the cancel the script and what it
 * started have to end, and another program of the same name has to stay.
 */
async function cancelSlowInstall() {
  const name = 'cancel';
  let isSlow = false;
  const silent = createServer(() => (isSlow = true)).listen(0, '127.0.0.1');
  await once(silent, 'listening');
  const other = mac
    ? spawn('/bin/sh', ['-c', 'sleep 600; :'])
    : spawn('powershell', ['-NoProfile', '-Command', 'Start-Sleep 600']);
  const address = `http://127.0.0.1:${silent.address().port}`;
  const engine = await startEngine({ UV_DOWNLOAD_URL: address });
  await engine.ask('POST', '/run', { items: ['uv'], mode: 'auto' });
  await follow(engine, (run) => isSlow || run.phase !== 'running');
  const tree = startedBy(engine.id).filter(([, , it]) => !/^(AccountSwitch|conhost)/.test(it));
  expect(name, isSlow && tree.length, 'the install did not run when it was cancelled');
  const from = Date.now();
  await engine.ask('POST', '/cancel');
  const run = await follow(engine, isOver);
  const names = tree.map(([, , it]) => it).join(', ');
  Object.assign(row(name), {
    before: names,
    after: run.phase,
    seconds: Math.round((Date.now() - from) / 1000),
  });
  const left = new Set(running().map(([id]) => id));
  expect(name, run.items[0].reason === 'CANCELLED', `the item ended ${run.items[0].reason}`);
  const alive = tree.filter(([id]) => left.has(id)).map(([, , it]) => it);
  expect(name, !alive.length, `still runs: ${alive.join(', ')}`);
  expect(name, left.has(other.pid), 'a program of somebody else was ended');
  expect(name, !inNewShell('uv --version'), 'uv is there all the same');
  other.kill();
  await engine.close();
  silent.closeAllConnections();
  silent.close();
}

/** Fast control for the Blender that was just installed, and whether its program starts. */
async function installControl(engine) {
  const id = 'blender-control';
  const ran = (await install(engine, [id])).get(id);
  const { status } = (await engine.check()).get(id);
  row(id).after = status;
  expect(id, ran.status === 'done', `ended ${ran.status} ${ran.reason ?? ''} ${ran.message ?? ''}`);
  expect(id, status === 'installed', 'the second check does not find it');
  const program = join(process.env.LOCALAPPDATA, 'AccountSwitch/control/control.exe');
  const said = inNewShell(`"${program}" list blender`);
  expect(id, said?.includes('"ok":true'), `control.exe says ${said}`);
}

function lookAtSettings(before) {
  if (mac) {
    const text = textOf(profile);
    const blocks = text.split('# >>> AccountSwitch PATH >>>').length - 1;
    expect('.zshrc', blocks === 1, `our block is there ${blocks} times`);
    expect('.zshrc', text.startsWith(before.profile), 'what was there has changed');
    const backup = textOf(profile + '.accountswitch-bak');
    expect('.zshrc', backup === before.profile, 'the backup is not the file as it was');
    row('.zshrc').after = 'our block, with a backup';

    expect('disk images', images() === before.images, 'one is still attached');
    const marks = execSync('xattr -lr ~/Applications', { ...output, maxBuffer: 1e9 });
    expect('apps', !marks.includes('com.apple.quarantine'), 'a quarantine mark');
    // Design System is not notarized, and opens because it has no mark.
    for (const id of ['paseo', 'ego-lite'])
      try {
        execFileSync('spctl', ['--assess', '--type', 'execute', APPS[id]], output);
      } catch (error) {
        expect(id, false, `Gatekeeper: ${error.stderr.trim()}`);
      }
    return;
  }
  const [kind, ...entries] = userPath();
  const [, ...old] = before.user;
  expect('user PATH', kind === 'ExpandString', `it has become ${kind}`);
  const kept = entries.filter((entry) => old.includes(entry));
  expect('user PATH', kept.join(';') === old.filter(Boolean).join(';'), 'an entry was changed');
  const added = entries.filter((entry) => entry && !old.includes(entry));
  row('user PATH').after = `added: ${added.join(' ')}`;
}

function lookAtLog(data) {
  const folder = join(data, 'logs');
  const names = readdirSync(folder).filter((file) => file.startsWith('setup-'));
  const log = names.map((file) => textOf(join(folder, file))).join('');
  const path = newPath();
  expect('log', log.length, 'it is empty');
  expect('log', !log.includes(CANARY), 'a value of the environment');
  expect('log', !log.includes(path), 'the PATH');
  expect('log', !TOKENS.test(log), 'something like a token');
  return row('log').wrong.length ? '(not shown)' : log;
}

/**
 * How many questions about a newest version GitHub still answers this address: 60 an hour, which the
 * computers of other people's runs share. At 0 the items from GitHub fail, whatever the engine does.
 */
async function questionsLeft() {
  const answer = await fetch('https://api.github.com/rate_limit', {});
  return (await answer.json()).resources.core.remaining;
}

let engine;
let log = '';
/** The programs that the engine started. */
const seen = new Set();

async function trial() {
  takeAway();
  await cancelSlowInstall();

  engine = await startEngine();
  const { catalog } = await engine.ask('GET', '');
  // Apple's own window installs Git on a Mac, so the one of the runner stays.
  const items = catalog.items
    .map(({ id }) => id)
    .filter((id) => !LEFT_OUT.test(id) && !(mac && id === 'git'));
  const old = {
    ...settings(),
    connections: connections(),
    python3: inNewShell('python3 --version'),
  };

  const left = await questionsLeft();
  const before = await engine.check();
  const first = await install(engine, items, () => {
    for (const [, , name] of startedBy(engine.id)) seen.add(name.replace(/\.exe$/, ''));
  });
  const after = await engine.check();
  for (const id of items) {
    const [was, ran, is] = [before, first, after].map((found) => found.get(id));
    const said = look(id);
    Object.assign(row(id), {
      before: was.status,
      after: `${is.status} ${is.foundVersion ?? ''}`.trim(),
      seconds: Math.round((Date.parse(ran.finishedAt) - Date.parse(ran.startedAt)) / 1000),
    });
    expect(id, was.status === 'missing', `it was ${was.status} before`);
    if (NEEDS_USER[id]) {
      expect(id, ran.reason === NEEDS_USER[id], `ended ${ran.status} ${ran.reason ?? ''}`);
      continue;
    }
    expect(
      id,
      ran.status === 'done',
      `ended ${ran.status} ${ran.reason ?? ''} ${ran.message ?? ''}`,
    );
    expect(id, is.status === 'installed', 'the second check does not find it');
    expect(id, said, 'a new terminal does not find it');
    if (said && is.foundVersion && !(id in APPS))
      expect(id, said.includes(is.foundVersion), `a new terminal says ${said.split('\n')[0]}`);
  }
  const leftNow = await questionsLeft();
  row("GitHub's answers left").after = `${left}, then ${leftNow}`;
  expect("GitHub's answers left", leftNow, 'none, so the items from GitHub fail: the runner');
  if (!mac) await installControl(engine);
  lookAtSettings(old);
  const started = running().filter(([, , name]) => /^(Paseo|DesignSystem|KnowThings)/.test(name));
  expect('apps', !started.length, `opened by itself: ${started.map(([, , name]) => name)}`);
  const isSame = JSON.stringify(connections()) === JSON.stringify(old.connections);
  expect('MCP connections', isSame, `now ${connections().join(', ')}`);
  if (mac)
    expect('python3', inNewShell('python3 --version') === old.python3, `it was ${old.python3}`);

  const settled = JSON.stringify(settings());
  const from = Date.now();
  const second = await install(engine, items);
  row('second run').seconds = Math.round((Date.now() - from) / 1000);
  for (const [id, { reason, message }] of second)
    if (first.get(id).status === 'done' || NEEDS_USER[id])
      expect('second run', reason === NEEDS_USER[id] && (reason || message === ALREADY), id);
  expect('second run', JSON.stringify(settings()) === settled, 'it changed the PATH');

  log = lookAtLog(engine.data);
  const downloads = join(engine.data, 'downloads');
  const rest = existsSync(downloads) ? readdirSync(downloads) : [];
  expect('downloads', !rest.length, `left behind: ${rest.join(', ')}`);
  await engine.close();
  row('longest wait for an answer').after = `${slowest.ms} ms, at ${slowest.at}`;
}

try {
  await trial();
} catch (error) {
  console.error(error);
  expect('this script', false, error.message);
  if (engine) log = lookAtLog(engine.data);
}
if (asked === 'rust')
  expect('engine', !seen.has('AccountSwitch-setup'), 'it started the Node engine');
const wrong = [...rows.values()].some((one) => one.wrong.length);
const table = [
  `### ${process.platform}${withoutWinget ? ' without winget' : ''}: installed by ${program}`,
  '',
  '| item | before | after | seconds | wrong |',
  '|---|---|---|---|---|',
  ...[...rows].map(([name, one]) =>
    [
      '',
      name,
      one.before,
      one.after,
      one.seconds,
      one.wrong.join('; ').replace(/\s+/g, ' ') || '-',
      '',
    ].join(' | '),
  ),
  '',
].join('\n');
if (wrong) console.log(`::group::The log of the setup\n${log}\n::endgroup::`);
console.log(table);
appendFileSync(GITHUB_STEP_SUMMARY, table);
process.exit(wrong ? 1 : 0);
