import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { installSteps } from './helpers/setup-install-helpers.mjs';
import { checkFacts, installFacts, catalog, PINS } from './helpers/setup-facts.mjs';

const byId = new Map(catalog.items.map((item) => [item.id, item]));

test('the catalog has every item of the spec, once, in the spec order', () => {
  assert.deepEqual(
    catalog.items.map((item) => item.id),
    [
      'git',
      'gh',
      'node',
      'wrangler',
      'vercel',
      'uv',
      'python',
      'env',
      'py-packages',
      'shared-mcp',
      'retired-mcp',
      'claude',
      'codex',
      'figma',
      'kordoc',
      'paseo',
      'paseo-settings',
      'ego-lite',
      'design-system',
      'knowthings',
      'rhino',
      'rhino-settings',
      'blender',
      'zwcad',
      'rhino-control',
      'blender-control',
      'zwcad-control',
      'ai-settings',
    ],
  );
  assert.equal(byId.size, catalog.items.length);
});

test('the catalog survives JSON unchanged, so the page can render from it', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(catalog)), catalog);
});

test('every item has Korean text and a known group, and dependencies come first', () => {
  const groups = new Set(catalog.groups.map((group) => group.id));
  const seen = new Set();
  for (const item of catalog.items) {
    // A connection's name says it all, so it has no line of its own (#217).
    if (item.check.kind === 'mcp') assert.equal(item.description, '', item.id);
    else assert.match(item.description, /[가-힣]/, item.id);
    assert.match(item.install.summary, /[가-힣]/, item.id);
    assert.ok(item.label.length > 0, item.id);
    assert.ok(groups.has(item.group), item.id);
    assert.ok(item.install.steps.length > 0, item.id);
    for (const dependency of item.dependsOn) assert.ok(seen.has(dependency), item.id);
    seen.add(item.id);
  }
});

test('dependencies follow the spec rules', () => {
  const dependsOn = (id) => byId.get(id).dependsOn;
  assert.deepEqual(dependsOn('codex'), ['node']);
  assert.deepEqual(dependsOn('py-packages'), ['python']);
});

test('only the base group is on by default', () => {
  for (const group of catalog.groups) assert.equal(group.optional, group.id !== 'base', group.id);
});

test('the pins of the spec are what checks and installs use', () => {
  const step = (id, index = 0) => byId.get(id).install.steps[index];
  // Latest by default (SPEC 3.3): only Python and the Blender group keep a pin.
  assert.deepEqual([PINS.python, PINS.pythonInstaller, PINS.blender], ['3.13', '3.13.17', '5.3.1']);
  for (const gone of ['node', 'nodeMajor', 'gitInstaller', 'ghInstaller', 'cordyceps', 'rhinomcp'])
    assert.equal(PINS[gone], undefined, gone);
  // Without --version this id installs the newest LTS; any Node 22 or newer is left alone.
  assert.equal(step('node').id, 'OpenJS.NodeJS.LTS');
  assert.ok(!step('node').args.includes('--version'));
  assert.equal(byId.get('node').check.acceptVersion, '>=22');
  assert.equal(byId.get('node').pinnedVersion, 'latest');
  assert.deepEqual(step('blender').args.slice(-2), ['--version', '5.3.1']);
  assert.equal(step('gh').id, 'GitHub.cli');
  // The fallbacks of Git, GitHub CLI and Node are looked up when they run.
  assert.deepEqual(
    ['git', 'gh', 'node'].map((id) => [step(id, 1).kind, step(id, 1).source]),
    [
      ['download-latest', 'git-for-windows'],
      ['download-latest', 'gh'],
      ['download-latest', 'node-lts'],
    ],
  );
});

test('one Python item checks and installs every package, in one go (#155)', () => {
  const item = byId.get('py-packages');
  assert.equal(item.label, 'Python 패키지');
  assert.equal(item.group, 'base');
  assert.deepEqual(item.check.packages, [
    'openpyxl',
    'pypdf',
    'pdfplumber',
    'pymupdf',
    'pillow',
    'numpy',
    'requests',
    'beautifulsoup4',
    'python-dotenv',
    'pyshp',
    'pyproj',
    'shapely',
    'rtree',
    'rhino3dm',
    'trimesh',
  ]);
  assert.equal(item.install.steps.length, 1);
  assert.deepEqual(item.install.steps[0].packages, item.check.packages);
  for (const id of ['py-base', 'py-gis', 'py-3d']) assert.equal(byId.has(id), false, id);
});

test('every winget step has the standard flags and the declined exit code', () => {
  const wingets = installSteps.filter((step) => step.kind === 'winget');
  assert.equal(wingets.length, 8);
  for (const step of wingets) {
    assert.deepEqual(step.args.slice(0, 9), [
      'install',
      '--id',
      step.id,
      '-e',
      '--source',
      'winget',
      '--accept-source-agreements',
      '--accept-package-agreements',
      '--disable-interactivity',
    ]);
    assert.deepEqual(step.declinedExitCodes, [2316632332]);
    assert.match(step.program, /^%LOCALAPPDATA%\\Microsoft\\WindowsApps\\winget\.exe$/);
  }
  for (const step of installSteps.filter((s) => s.kind === 'download-installer'))
    assert.ok(step.declinedExitCodes.length > 0, step.url);
});

test('every download comes from a host the spec allows', () => {
  const allowed = new Set([
    'nodejs.org',
    'www.python.org',
    'github.com',
    'download.blender.org',
    'download.visualstudio.microsoft.com',
    'claude.ai',
    'astral.sh',
  ]);
  const urls = installSteps
    .filter((step) => step.kind !== 'manual' && step.url)
    .map((step) => step.url);
  assert.equal(urls.length, 5);
  for (const url of urls) {
    assert.equal(new URL(url).protocol, 'https:', url);
    assert.ok(allowed.has(new URL(url).hostname), url);
  }
});

test('retired plugins cannot be installed or downloaded', () => {
  for (const id of [
    'rhinomcp-plugin',
    'rhinomcp-launcher',
    'cordyceps-plugin',
    'blender-mcp-addon',
    'blender-mcp-start',
  ])
    assert.equal(byId.has(id), false);
  for (const pin of ['blenderMcp', 'blenderMcpSdk', 'blenderAddon', 'zwcadMcp'])
    assert.equal(PINS[pin], undefined);
  assert.deepEqual(byId.get('retired-mcp').install.steps, [{ kind: 'remove-retired-mcp' }]);
  assert.doesNotMatch(JSON.stringify(catalog), /factory-startup/);
});

test('Claude config writes are marked for the account-switch lock', () => {
  const script = byId.get('claude').install.steps.find((step) => step.kind === 'powershell-script');
  assert.equal(script.insideClaudeLock, true);
});

test('the wizard registers no MCP server, and only its own clean-up removes any (ADR-033)', () => {
  assert.doesNotMatch(JSON.stringify(catalog), /-mcp-add"|"mcp","add"/);
  const removing = catalog.items.filter((item) =>
    item.install.steps.some((step) => step.kind === 'remove-shared-mcp'),
  );
  assert.deepEqual(
    removing.map((item) => [item.id, item.check.kind]),
    [['shared-mcp', 'shared-mcp']],
  );
});

test('Claude Code tries the restore of a stopped update before the install script (SPEC 3.10)', () => {
  assert.deepEqual(
    byId.get('claude').install.steps.map((step) => step.kind),
    ['claude-restore', 'powershell-script'],
  );
});

test('the facts of the setup hold no personal paths', () => {
  const folder = new URL('../setup-manifest/', import.meta.url);
  const files = readdirSync(folder, { recursive: true }).filter((name) => /\.\w+$/.test(name));
  assert.ok(files.length > 5);
  for (const name of files)
    assert.doesNotMatch(
      readFileSync(new URL(name.replaceAll('\\', '/'), folder), 'utf8'),
      /C:\\{1,2}Users|\/Users\//,
      name,
    );
});

test('a line of a PowerShell script ends where the next can follow without a space', () => {
  const folder = new URL('../setup-manifest/scripts/', import.meta.url);
  for (const name of readdirSync(folder).filter((file) => file.endsWith('.ps1'))) {
    const lines = readFileSync(new URL(name, folder), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const [index, line] of lines.slice(0, -1).entries())
      assert.ok(/[;{}|,]$/.test(line) || lines[index + 1].startsWith('}'), `${name}: ${line}`);
  }
});

test('the look at Windows answers in UTF-8, asks each list of programs and changes nothing', () => {
  const script = checkFacts.snapshotScript;
  assert.match(
    script,
    /\[Console\]::OutputEncoding=New-Object System\.Text\.UTF8Encoding\(\$false\)/,
  );
  for (const place of ['HKLM:\\SOFTWARE', 'HKLM:\\SOFTWARE\\WOW6432Node', 'HKCU:\\SOFTWARE'])
    assert.ok(
      script.includes(`'${place}\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'`),
      place,
    );
  assert.doesNotMatch(
    script,
    /\b(Set|New|Remove|Rename|Clear|Move|Copy|Start|Invoke)-(?!Object\b)|SetEnvironmentVariable|SetValue/i,
  );
});

test('the Windows window looks for Paseo where the setup installs it', () => {
  const shell = readFileSync(new URL('../src/desktop/shell/ShellForm.cs', import.meta.url), 'utf8');
  const folders = [...shell.matchAll(/ExpandEnvironmentVariables\(@"([^"]+\\Paseo)"\)/g)];
  const { path, orPaths } = byId.get('paseo').check;
  assert.deepEqual(
    folders.map(([, folder]) => `${folder}\\Paseo.exe`),
    [path, ...orPaths],
  );
});

const isWindows = process.platform === 'win32';
test('PowerShell can read each of its scripts once it is one line', { skip: !isWindows }, () => {
  const scripts = [
    checkFacts.snapshotScript,
    installFacts.inUse.look,
    ...Object.values(installFacts.userSettings),
  ];
  assert.equal(scripts.length, 7);
  // It is only made, never started.
  const make =
    "$ErrorActionPreference='Stop';$input|Out-String|ConvertFrom-Json|" +
    'ForEach-Object{$_}|ForEach-Object{[void][scriptblock]::Create($_)}';
  const args = ['-NoProfile', '-NonInteractive', '-Command', make];
  execFileSync('powershell.exe', args, { input: JSON.stringify(scripts), windowsHide: true });
});
