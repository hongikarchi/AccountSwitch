import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog, PINS } from '../src/core/setup/manifest.ts';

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
      'claude',
      'codex',
      'paseo',
      'paseo-settings',
      'ego-lite',
      'rhino',
      'rhinomcp-plugin',
      'rhinomcp-launcher',
      'cordyceps-plugin',
      'rhino-settings',
      'blender',
      'blender-mcp-addon',
      'blender-mcp-start',
      'slack-app',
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
  assert.deepEqual(dependsOn('rhinomcp-launcher'), ['uv']);
  assert.deepEqual(dependsOn('rhinomcp-plugin'), ['rhino']);
  assert.deepEqual(dependsOn('cordyceps-plugin'), ['rhino']);
  assert.deepEqual(dependsOn('blender-mcp-addon'), ['blender']);
});

test('only the base group is on by default', () => {
  for (const group of catalog.groups) assert.equal(group.optional, group.id !== 'base', group.id);
});

test('the pins of the spec are what checks and installs use', () => {
  const step = (id, index = 0) => byId.get(id).install.steps[index];
  // Latest by default (SPEC 3.3): only Python and the Blender group keep a pin.
  assert.deepEqual(
    [PINS.python, PINS.pythonInstaller, PINS.blender, PINS.blenderMcp],
    ['3.13', '3.13.17', '5.3.1', '2.5.3'],
  );
  for (const gone of ['node', 'nodeMajor', 'gitInstaller', 'ghInstaller', 'cordyceps', 'rhinomcp'])
    assert.equal(PINS[gone], undefined, gone);
  // Without --version this id installs the newest LTS; any Node 22 or newer is left alone.
  assert.equal(step('node').id, 'OpenJS.NodeJS.LTS');
  assert.ok(!step('node').args.includes('--version'));
  assert.equal(byId.get('node').check.acceptVersion, '>=22');
  assert.equal(byId.get('node').pinnedVersion, 'latest');
  // rhinomcp is not pinned: the plugin installs the newest, its servers run the launcher.
  const launcher = '%LOCALAPPDATA%\\AccountSwitch\\mcp\\rhinomcp-launch.py';
  assert.equal(step('rhinomcp-plugin').version, undefined);
  assert.equal(byId.get('rhinomcp-plugin').check.version, undefined);
  assert.equal(
    byId.get('rhinomcp-plugin').check.root,
    '%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0\\rhinomcp',
  );
  assert.deepEqual(byId.get('rhinomcp-launcher').check, { kind: 'launcher', file: launcher });
  assert.deepEqual(step('rhinomcp-launcher'), { kind: 'launcher', file: launcher });
  assert.equal(step('cordyceps-plugin').version, undefined);
  assert.equal(byId.get('cordyceps-plugin').check.version, undefined);
  assert.equal(byId.get('cordyceps-plugin').check.marker, 'Cordyceps.gha');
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
  const steps = catalog.items.flatMap((item) => item.install.steps);
  const wingets = steps.filter((step) => step.kind === 'winget');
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
  for (const step of steps.filter((s) => s.kind === 'download-installer'))
    assert.ok(step.declinedExitCodes.length > 0, step.url);
});

test('every download comes from a host the spec allows', () => {
  const allowed = new Set([
    'nodejs.org',
    'www.python.org',
    'github.com',
    'download.blender.org',
    'claude.ai',
    'astral.sh',
    'raw.githubusercontent.com',
  ]);
  const urls = catalog.items
    .flatMap((item) => item.install.steps)
    .filter((step) => step.kind !== 'manual' && step.url)
    .map((step) => step.url);
  assert.ok(urls.length >= 5);
  for (const url of urls) {
    assert.equal(new URL(url).protocol, 'https:', url);
    assert.ok(allowed.has(new URL(url).hostname), url);
  }
});

test('blender telemetry stays off and its prefs are never reset', () => {
  const addon = byId.get('blender-mcp-addon').install.steps[0];
  assert.match(addon.sha256, /^[0-9a-f]{64}$/);
  assert.match(addon.url, /\/[0-9a-f]{40}\/addon\.py$/);
  assert.equal(addon.saveAs, 'blender_mcp_addon.py');
  // Its paths follow the Blender on the PC (#26), never one fixed series.
  for (const id of ['blender-mcp-addon', 'blender-mcp-start']) {
    const { check, install } = byId.get(id);
    assert.doesNotMatch(JSON.stringify([check, install.steps]), /Blender\\\\\d/, id);
    assert.ok(JSON.stringify(check).includes('{series}'), id);
  }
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

test('the catalog holds no personal paths', () => {
  assert.doesNotMatch(
    readFileSync(new URL('../src/core/setup/manifest.ts', import.meta.url), 'utf8'),
    /C:\\\\Users|\/Users\//,
  );
});
