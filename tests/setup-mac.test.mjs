import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macEnginePath } from '../src/core/system/environment.ts';
import { realInstallFiles } from '../src/core/setup/install-deps.ts';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { findLatest } from '../src/core/setup/install-latest.ts';
import {
  onTerminalPath,
  profileFile,
  profileFolders,
  profileLine,
} from '../src/core/setup/shell-profile.ts';
import {
  cardGroups,
  hasPrograms,
  initialPicks,
  missingItems,
} from '../src/ui/setup/setup-logic.ts';
import { until } from './helpers/setup-install-helpers.mjs';
import {
  APPS,
  BIN,
  exit,
  fakeMac,
  HOME,
  itemOf,
  LATEST,
  LATEST_URLS,
  latestAnswer,
  NODE,
  ok,
  PASEO_SETTINGS,
  PRETEND_DOWNLOAD,
  runItems,
  SECRET,
  START_PATH,
  TOOLS,
  withMacRunner,
  ZSHRC,
} from './helpers/setup-mac-helpers.mjs';
import { runChecks } from './helpers/engine/checks.mjs';
import { setupOn } from './helpers/engine/runs.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';
import { catalog, catalogFor, checkFacts } from './helpers/setup-facts.mjs';

const { test } = engineTests();

// The 설치 tab on macOS (SPEC 3.12). Every command, download and file here is a fake.

const mac = catalogFor('darwin');
const macItem = (id) => mac.items.find((item) => item.id === id);
const PROFILE_START = '# >>> AccountSwitch PATH >>>';
const PROFILE_END = '# <<< AccountSwitch PATH <<<';
const BLOCK = (folders) => `${PROFILE_START}\nexport PATH="$PATH:${folders}"\n${PROFILE_END}\n`;
const resultOf = (report, id) => report.results.find((result) => result.id === id);
const ALL_PACKAGES = macItem('py-packages').check.packages;

// --- The catalog

test('macOS has the base programs, the terminals, Paseo and the AI settings, in catalog order', () => {
  assert.deepEqual(
    mac.items.map((item) => item.id),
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
      'claude',
      'codex',
      'figma',
      'kordoc',
      'paseo',
      'paseo-settings',
      'ego-lite',
      'design-system',
      'ai-settings',
    ],
  );
  assert.deepEqual(
    mac.groups.map((group) => group.id),
    ['base', 'claude', 'codex', 'figma', 'kordoc', 'paseo', 'ego', 'design-system', 'ai'],
  );
});

test('a macOS item keeps its id, label and group, and nothing of it is a Windows step', () => {
  const windowsOnly = ['winget', 'powershell-script', 'download-installer', 'download-latest'];
  const seen = new Set();
  for (const item of mac.items) {
    const windows = catalog.items.find((entry) => entry.id === item.id);
    assert.equal(item.label, windows.label, item.id);
    assert.equal(item.group, windows.group, item.id);
    assert.equal(item.pinnedVersion, windows.pinnedVersion, item.id);
    assert.equal(item.mayElevate, false, item.id);
    assert.match(item.install.summary, /[가-힣]/, item.id);
    for (const step of item.install.steps)
      assert.equal(windowsOnly.includes(step.kind), false, `${item.id}: ${step.kind}`);
    assert.doesNotMatch(
      JSON.stringify([item.check, item.install]),
      /%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|%ProgramFiles%|\.exe/,
    );
    for (const dependency of item.dependsOn) assert.ok(seen.has(dependency), item.id);
    seen.add(item.id);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(mac)), mac);
});

test('macOS dependencies: Python comes through uv, and its packages need both', () => {
  assert.deepEqual(macItem('python').dependsOn, ['uv']);
  const packages = macItem('py-packages');
  assert.deepEqual(packages.dependsOn, ['python', 'uv']);
  const windows = catalog.items.find((entry) => entry.id === 'py-packages');
  assert.deepEqual(packages.check.packages, windows.check.packages);
  assert.deepEqual(packages.install.steps[0].packages, windows.check.packages);
  assert.deepEqual(macItem('codex').dependsOn, ['node']);
  assert.deepEqual(macItem('paseo-settings').dependsOn, ['paseo']);
});

test('the Windows catalog is unchanged by the macOS entries', () => {
  assert.equal(catalogFor('win32').items.length, catalog.items.length);
  assert.equal(catalog.items.find((item) => item.id === 'git').install.steps[0].kind, 'winget');
  assert.equal(catalog.items.find((item) => item.id === 'git').mayElevate, true);
  assert.deepEqual(catalog.items.find((item) => item.id === 'python').dependsOn, []);
  assert.deepEqual(catalogFor('linux').items, []);
});

// --- Finding the newest releases

const reader = (answers) => async (url) => {
  const answer = answers(url);
  if (answer === undefined) throw new Error(`unexpected address ${url}`);
  return Buffer.from(answer);
};

test('the newest macOS files come with their publisher hash, and no other platform is taken', async () => {
  const node = await findLatest('node-lts-mac', reader(latestAnswer));
  assert.equal(node.url, LATEST_URLS.node);
  assert.equal(node.version, LATEST.node);
  assert.match(node.sha256, /^[0-9a-f]{64}$/);
  assert.notEqual(node.sha256, '0'.repeat(64));
  const gh = await findLatest('gh-mac', reader(latestAnswer));
  assert.equal(gh.url, LATEST_URLS.gh);
  assert.notEqual(gh.sha256, '0'.repeat(64));
  const paseo = await findLatest('paseo-mac', reader(latestAnswer));
  assert.equal(paseo.url, LATEST_URLS.paseo);
  assert.notEqual(paseo.sha256, '0'.repeat(64));
});

test('a macOS release without the expected file or hash is refused', async () => {
  const noAsset = () => JSON.stringify({ assets: [{ name: 'gh_2.0.0_linux_arm64.tar.gz' }] });
  await assert.rejects(findLatest('gh-mac', reader(noAsset)), { reason: 'LATEST_UNKNOWN' });
  const noDigest = () =>
    JSON.stringify({
      assets: [{ name: 'Paseo-1.2.3-arm64.dmg', browser_download_url: LATEST_URLS.paseo }],
    });
  await assert.rejects(findLatest('paseo-mac', reader(noDigest)), { reason: 'LATEST_UNKNOWN' });
});

test('the macOS install scripts are on the host list, and nothing else of those hosts', () => {
  assert.equal(isAllowedDownload('https://claude.ai/install.sh'), true);
  assert.equal(isAllowedDownload('https://astral.sh/uv/install.sh'), true);
  assert.equal(isAllowedDownload('https://claude.ai/other.sh'), false);
  for (const url of Object.values(LATEST_URLS)) assert.equal(isAllowedDownload(url), true, url);
});

// --- The engine's PATH

test('the engine PATH is the one it started with, then the install folders it lacks', () => {
  assert.equal(
    macEnginePath('/usr/bin:/bin', HOME),
    `/usr/bin:/bin:${BIN}:${NODE}/bin:/opt/homebrew/bin:/usr/local/bin`,
  );
  assert.equal(
    macEnginePath(`/opt/homebrew/bin:${BIN}/:/usr/bin`, HOME),
    `/opt/homebrew/bin:${BIN}/:/usr/bin:${NODE}/bin:/usr/local/bin`,
  );
  assert.equal(macEnginePath(undefined, HOME).startsWith(BIN), true);
});

test('a check sets the engine PATH on macOS, so a program installed since the start is found', async () => {
  const pc = fakeMac({ present: [`${BIN}/uv`, `${BIN}/uvx`] });
  const report = await runChecks(pc.check);
  assert.equal(report.supported, true);
  assert.equal(pc.env.PATH, `${START_PATH}:${BIN}:${NODE}/bin:/opt/homebrew/bin:/usr/local/bin`);
  assert.equal(resultOf(report, 'uv').status, 'installed');
  assert.equal(resultOf(report, 'uv').foundVersion, '0.13.13');
  assert.equal(resultOf(report, 'uv').notOnPath, undefined);
  // Nothing of Windows runs.
  assert.equal(
    pc.calls.some((call) => /powershell|winget|tasklist/i.test(call.program)),
    false,
  );
});

test('a check never passes on a key or an account folder to what it runs', async () => {
  const pc = fakeMac({ present: [`${BIN}/uv`, `${BIN}/uvx`, '/usr/bin/git'] });
  await runChecks(pc.check);
  assert.ok(pc.calls.length > 0);
  for (const call of pc.calls) assert.doesNotMatch(JSON.stringify(call.env ?? {}), /do-not-leak/);
});

// --- Git

test("without Apple's developer tools the git stub is never run, and Git is missing", async () => {
  const pc = fakeMac({ present: ['/usr/bin/git'], developerTools: false });
  const report = await runChecks(pc.check, [macItem('git')]);
  assert.equal(report.results[0].status, 'missing');
  assert.deepEqual(
    pc.calls.map((call) => [call.program, ...call.args]),
    [['/usr/bin/xcode-select', '-p']],
  );
});

test('a developer folder that does not hold git does not count either', async () => {
  const pc = fakeMac({
    present: ['/usr/bin/git'],
    developerTools: false,
    on: (request, name) => (name === 'xcode-select' ? ok('/Gone/Developer\n') : undefined),
  });
  const report = await runChecks(pc.check, [macItem('git')]);
  assert.equal(report.results[0].status, 'missing');
  assert.equal(pc.named('git').length, 0);
});

test('with the developer tools, git is installed and reports its version', async () => {
  const pc = fakeMac({ present: ['/usr/bin/git'] });
  const report = await runChecks(pc.check, [macItem('git')]);
  assert.equal(report.results[0].status, 'installed');
  assert.equal(report.results[0].foundVersion, '2.50.1');
  assert.equal(pc.named('git')[0].program, '/usr/bin/git');
});

test('a Git from elsewhere on PATH counts even without the developer tools', async () => {
  const pc = fakeMac({
    present: ['/usr/bin/git', '/opt/homebrew/bin/git'],
    developerTools: false,
  });
  const report = await runChecks(pc.check, [macItem('git')]);
  assert.equal(report.results[0].status, 'installed');
  assert.equal(pc.named('git')[0].program, '/opt/homebrew/bin/git');
});

test("installing Git opens Apple's window and leaves the rest to the user", () =>
  withMacRunner({ present: ['/usr/bin/git'], developerTools: false }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['git']);
    assert.equal(run.phase, 'finished');
    const git = itemOf(run, 'git');
    assert.equal(git.status, 'needs-user');
    assert.equal(git.reason, 'DEVELOPER_TOOLS_WINDOW');
    assert.match(git.message, /설치/);
    const install = mac.named('xcode-select').filter((call) => call.args[0] === '--install');
    assert.equal(install.length, 1);
    assert.equal(install[0].program, '/usr/bin/xcode-select');
    assert.equal(mac.named('git').length, 0);
    assert.equal(mac.downloads.length, 0);
  }));

test('a window that could not open fails the Git item', () =>
  withMacRunner(
    {
      developerTools: false,
      on: (request, name) =>
        name === 'xcode-select' && request.args[0] === '--install' ? exit(1) : undefined,
    },
    async ({ runner }) => {
      const run = await runItems(runner, ['git']);
      assert.equal(itemOf(run, 'git').status, 'failed');
    },
  ));

// --- Archives: gh and node

/** A tar that "unpacks" the given files into the folder it is told. */
const unpacking =
  (...inside) =>
  (request, name, pc) => {
    if (name !== 'tar') return undefined;
    const folder = request.args[request.args.indexOf('-C') + 1];
    for (const file of inside) pc.add(`${folder}/${file}`);
    return ok();
  };

test('gh: the newest zip is hashed, unpacked, and its program put in ~/.local/bin', () =>
  withMacRunner({ on: unpacking('bin/gh', 'LICENSE') }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['gh']);
    assert.equal(itemOf(run, 'gh').status, 'done');
    assert.equal(itemOf(run, 'gh').foundVersion, '2.106.1');
    assert.deepEqual(mac.downloads, [
      'https://api.github.com/repos/cli/cli/releases/latest',
      LATEST_URLS.gh,
    ]);
    const [tar] = mac.named('tar');
    assert.equal(tar.program, '/usr/bin/tar');
    assert.equal(tar.args[0], '-xf');
    assert.deepEqual(tar.args.slice(-2), ['--strip-components', '1']);
    assert.equal(mac.has(`${BIN}/gh`), true);
    // Nothing is left behind: the download, the unpack folder, the temporary copy.
    assert.equal(mac.has(tar.args[1]), false);
    assert.equal(mac.has(tar.args[3]), false);
    assert.equal(
      [...mac.files.store.keys()].some((path) => path.includes('.new-')),
      false,
    );
    // New terminals did not find ~/.local/bin, so the profile gets it, once.
    assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin'));
  }));

test('gh: a download that does not match its hash is never unpacked', () =>
  withMacRunner(
    {
      fetch: async (url) => new Response(latestAnswer(url) ?? 'tampered'),
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['gh']);
      assert.equal(itemOf(run, 'gh').status, 'failed');
      assert.equal(itemOf(run, 'gh').reason, 'HASH_MISMATCH');
      assert.equal(mac.named('tar').length, 0);
      assert.equal(mac.has(`${BIN}/gh`), false);
      assert.equal(mac.text(ZSHRC), undefined);
    },
  ));

test('gh: an archive without the program installs nothing', () =>
  withMacRunner({ on: unpacking('LICENSE') }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['gh']);
    assert.equal(itemOf(run, 'gh').status, 'failed');
    assert.equal(itemOf(run, 'gh').reason, 'ARCHIVE_UNEXPECTED');
    assert.equal(mac.has(`${BIN}/gh`), false);
  }));

test('a gh that is already there, from Homebrew, is left alone', () =>
  withMacRunner({ present: ['/opt/homebrew/bin/gh'] }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['gh'], 'auto');
    assert.equal(itemOf(run, 'gh').status, 'done');
    assert.equal(mac.downloads.length, 0);
    assert.equal(mac.named('tar').length, 0);
    assert.equal(mac.text(ZSHRC), undefined);
  }));

test('node: the newest LTS tarball becomes ~/.local/node, and its bin goes on the terminal PATH', () =>
  withMacRunner(
    { on: unpacking('bin/node', 'bin/npm', 'lib/node_modules/npm/bin/npm-cli.js') },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['node']);
      assert.equal(itemOf(run, 'node').status, 'done');
      assert.deepEqual(mac.downloads, [
        'https://nodejs.org/dist/index.json',
        `https://nodejs.org/dist/v${LATEST.node}/SHASUMS256.txt`,
        LATEST_URLS.node,
      ]);
      assert.equal(mac.has(`${NODE}/bin/node`), true);
      assert.equal(mac.has(`${NODE}/lib/node_modules/npm/bin/npm-cli.js`), true);
      // Unpacked next to the target, so the rename stays on one disk.
      assert.match(mac.named('tar')[0].args[3], /^\/Users\/tester\/\.local\/node\.unpack-/);
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/node/bin'));
    },
  ));

test('node: a ~/.local/node that already exists is never replaced', () =>
  withMacRunner({ present: [`${NODE}/README.md`] }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['node']);
    assert.equal(itemOf(run, 'node').status, 'needs-user');
    assert.equal(itemOf(run, 'node').reason, 'TARGET_EXISTS');
    assert.equal(mac.downloads.length, 0);
    assert.equal(mac.has(`${NODE}/README.md`), true);
  }));

test('an older Node from elsewhere is kept in auto mode', () =>
  withMacRunner({ present: ['/opt/homebrew/bin/node'] }, async ({ runner, mac }) => {
    mac.versions.node = 'v18.20.0';
    const run = await runItems(runner, ['node'], 'auto');
    assert.equal(itemOf(run, 'node').status, 'skipped');
    assert.equal(itemOf(run, 'node').reason, 'OTHER_VERSION_KEPT');
    assert.equal(mac.downloads.length, 0);
  }));

// --- Scripts: uv and Claude Code

test('uv: the script is saved through the host list and run by sh, without editing profiles', () =>
  withMacRunner(
    {
      on: (request, name, pc) => {
        if (name !== 'sh') return undefined;
        pc.add(`${BIN}/uv`);
        pc.add(`${BIN}/uvx`);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['uv']);
      assert.equal(itemOf(run, 'uv').status, 'done');
      assert.deepEqual(mac.downloads, ['https://astral.sh/uv/install.sh']);
      const [sh] = mac.named('sh');
      assert.equal(sh.program, '/bin/sh');
      assert.equal(sh.args.length, 1);
      assert.match(sh.args[0], /uv-install\.sh$/);
      assert.equal(sh.env.UV_NO_MODIFY_PATH, '1');
      assert.doesNotMatch(JSON.stringify(sh.env), new RegExp(SECRET));
      assert.equal(sh.env.CLAUDE_CONFIG_DIR, undefined);
      // The saved script is removed, and the profile has its one writer.
      assert.equal(mac.has(sh.args[0]), false);
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin'));
      assert.equal(mac.insideLock.length, 0);
    },
  ));

test('claude: the script runs with bash inside the account lock', () =>
  withMacRunner(
    {
      on: (request, name, pc) => {
        if (name !== 'bash') return undefined;
        pc.add(`${BIN}/claude`);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['claude']);
      assert.equal(itemOf(run, 'claude').status, 'done');
      assert.deepEqual(mac.downloads, ['https://claude.ai/install.sh']);
      const [bash] = mac.named('bash');
      assert.equal(bash.program, '/bin/bash');
      assert.equal(mac.insideLock.includes(bash), true);
      assert.equal(bash.env.CLAUDE_CONFIG_DIR, undefined);
      assert.equal(bash.env.CLAUDECODE, undefined);
      assert.doesNotMatch(JSON.stringify(bash.env), new RegExp(SECRET));
      // Paseo is not running, so nothing is said about restarting it.
      assert.equal(itemOf(run, 'claude').message, undefined);
    },
  ));

test('claude installed while Paseo runs says Paseo has to start again; nothing is killed', () =>
  withMacRunner(
    {
      running: ['Paseo'],
      on: (request, name, pc) => {
        if (name !== 'bash') return undefined;
        pc.add(`${BIN}/claude`);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['claude']);
      assert.equal(itemOf(run, 'claude').status, 'done');
      assert.match(itemOf(run, 'claude').message, /Paseo/);
      assert.deepEqual(mac.named('pgrep')[0].args, ['-x', 'Paseo']);
      assert.equal(
        mac.calls.some((call) => /kill/.test(call.program)),
        false,
      );
    },
  ));

const isScript = (request) => /-install\.sh$/.test(request.args[0] ?? '');

test('a script runs from the home folder, and the log names its address', () =>
  withMacRunner({}, async ({ runner, mac }) => {
    await runItems(runner, ['claude']);
    const [script, ...more] = mac.calls.filter(isScript);
    assert.deepEqual(more, []);
    assert.equal(script.args.length, 1);
    assert.match(script.args[0], /[\\/]downloads[\\/]claude-install\.sh$/);
    assert.equal(script.cwd, HOME);
    assert.match(mac.log(), /\$ \/bin\/bash: https:\/\/claude\.ai\/install\.sh/);
  }));

for (const [how, end, reason] of [
  ['failed', () => exit(1), 'INSTALL_FAILED'],
  ['timed out', () => ({ ...exit(null), timedOut: true }), 'TIMEOUT'],
  [
    'was killed by a cancel',
    async (runner) => {
      await runner.cancel();
      return { ...exit(null), cancelled: true };
    },
    'CANCELLED',
  ],
])
  test(`a script that ${how} is removed all the same`, () => {
    let running;
    let saved;
    return withMacRunner(
      {
        on: (request, _name, pc) => {
          if (!isScript(request)) return undefined;
          [saved] = request.args;
          assert.equal(pc.text(saved), PRETEND_DOWNLOAD);
          return end(running);
        },
      },
      async ({ runner, mac }) => {
        running = runner;
        const run = await runItems(runner, ['uv']);
        assert.equal(itemOf(run, 'uv').reason, reason);
        assert.ok(saved);
        assert.equal(mac.has(saved), false);
      },
    );
  });

test('a script that timed out and cannot be removed stays a TIMEOUT', () =>
  withMacRunner(
    { on: (request) => (isScript(request) ? { ...exit(null), timedOut: true } : undefined) },
    async ({ runner, mac }) => {
      mac.files.remove = () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      };
      const run = await runItems(runner, ['uv']);
      assert.equal(itemOf(run, 'uv').reason, 'TIMEOUT');
      assert.match(mac.log(), /임시 파일 지우기 실패: .*uv-install\.sh \(EPERM\)/);
    },
  ));

test('a cancel while a script waits for the account lock runs nothing and removes the script', () =>
  withMacRunner({}, async ({ runner, mac }) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    mac.check.exclusive = (task) => held.then(task);
    const script = () =>
      [...mac.files.store.keys()].find((path) => path.endsWith('claude-install.sh'));
    await runner.start({ items: ['claude'], mode: 'check' });
    await until(script, 'script saved');
    await runner.cancel();
    await runner.settled();
    assert.equal(itemOf(runner.progress(), 'claude').reason, 'CANCELLED');
    assert.equal(script(), undefined);
    release();
    await held;
    assert.deepEqual(mac.calls.filter(isScript), []);
  }));

test('a script that leaves the host list is never saved nor run', () =>
  withMacRunner(
    {
      fetch: async () =>
        new Response(null, { status: 302, headers: { location: 'https://example.com/a.sh' } }),
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['uv']);
      assert.equal(itemOf(run, 'uv').reason, 'DOWNLOAD_BLOCKED');
      assert.deepEqual(mac.calls.filter(isScript), []);
      assert.equal(
        [...mac.files.store.keys()].some((path) => path.includes('uv-install')),
        false,
      );
    },
  ));

// --- Python through uv

test('python: uv installs 3.13, and an item without uv waits for it', () =>
  withMacRunner(
    {
      present: [`${BIN}/uv`, `${BIN}/uvx`],
      on: (request, name, pc) => {
        if (name !== 'uv' || request.args[0] !== 'python') return undefined;
        pc.add(`${BIN}/python3.13`);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['python']);
      assert.equal(itemOf(run, 'python').status, 'done');
      assert.equal(itemOf(run, 'python').foundVersion, '3.13.9');
      const install = mac.named('uv').find((call) => call.args[0] === 'python');
      assert.equal(install.program, `${BIN}/uv`);
      assert.deepEqual(install.args, ['python', 'install', '3.13']);
      assert.equal(install.cwd, HOME);
    },
  ));

test('python without uv is skipped, naming what it waits for', () =>
  withMacRunner({}, async ({ runner, mac }) => {
    const run = await runItems(runner, ['python']);
    assert.equal(itemOf(run, 'python').status, 'skipped');
    assert.equal(itemOf(run, 'python').reason, 'WAITING_FOR');
    assert.match(itemOf(run, 'python').message, /uv/);
    assert.equal(mac.named('uv').length, 0);
  }));

test('a uv that went away since the check: the item says to install it first', async () => {
  for (const id of ['python', 'py-packages'])
    await withMacRunner(
      {
        present: [`${BIN}/uv`, `${BIN}/uvx`, `${BIN}/python3.13`],
        on: (_request, name, pc) => {
          // The last look before the step: uv is there for its own check and gone after.
          if (name === 'uvx') pc.drop(`${BIN}/uv`);
          // Without this Python is there already, and the python item has nothing to do.
          return id === 'python' && name === 'python3.13' ? exit(1) : undefined;
        },
      },
      async ({ runner, mac }) => {
        const item = itemOf(await runItems(runner, [id]), id);
        assert.deepEqual(
          [item.status, item.reason, item.message],
          ['failed', 'UV_MISSING', 'uv를 찾지 못했습니다. 먼저 설치하세요.'],
        );
        assert.deepEqual(
          mac.named('uv').filter((call) => call.args[0] !== '--version'),
          [],
        );
      },
    );
});

test('packages are asked of the interpreter itself, and only the missing ones are installed', () =>
  withMacRunner(
    {
      present: [`${BIN}/uv`, `${BIN}/uvx`, `${BIN}/python3.13`],
      packages: ALL_PACKAGES.filter((name) => !['shapely', 'rtree'].includes(name)),
      on: (request, name, pc) => {
        if (name !== 'uv' || request.args[0] !== 'pip') return undefined;
        for (const package_ of request.args.slice(5)) pc.packages.add(package_);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['py-packages']);
      assert.equal(itemOf(run, 'py-packages').status, 'done');
      const asked = mac.named('python3.13').find((call) => call.args[0] === '-c');
      assert.equal(asked.args[1], checkFacts.findPackages);
      assert.deepEqual(asked.args.slice(2), ALL_PACKAGES);
      const install = mac.named('uv').find((call) => call.args[0] === 'pip');
      assert.deepEqual(install.args, [
        'pip',
        'install',
        '--python',
        `${BIN}/python3.13`,
        '--break-system-packages',
        'shapely',
        'rtree',
      ]);
      // Never pip itself: a managed Python refuses it.
      assert.equal(
        mac.calls.some((call) => call.args.includes('-m') && call.args.includes('pip')),
        false,
      );
    },
  ));

test('a package check without Python says every package is missing and runs nothing', async () => {
  const pc = fakeMac();
  const report = await runChecks(pc.check, [macItem('python'), macItem('py-packages')]);
  assert.equal(resultOf(report, 'py-packages').status, 'missing');
  assert.deepEqual(resultOf(report, 'py-packages').missingPackages, ALL_PACKAGES);
  assert.deepEqual(resultOf(report, 'py-packages').waitingFor, ['python']);
  assert.equal(pc.calls.length, 0);
});

test('a Python that cannot answer leaves the packages unknown, not missing', async () => {
  const pc = fakeMac({
    present: [`${BIN}/python3.13`],
    on: (request) => (request.args[0] === '-c' ? exit(1) : undefined),
  });
  const report = await runChecks(pc.check, [macItem('py-packages')]);
  assert.equal(report.results[0].status, 'error');
});

// --- Codex CLI

test('codex: npm runs as node with the npm script, under the prefix ~/.local', () =>
  withMacRunner(
    {
      present: ['/usr/local/bin/node', '/usr/local/lib/node_modules/npm/bin/npm-cli.js'],
      on: (request, name, pc) => {
        if (name !== 'node' || !request.args.includes('install')) return undefined;
        pc.add(`${BIN}/codex`);
        return ok();
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['codex']);
      assert.equal(itemOf(run, 'codex').status, 'done');
      const npm = mac.named('node').find((call) => call.args.includes('install'));
      assert.equal(npm.program, '/usr/local/bin/node');
      assert.deepEqual(npm.args, [
        '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
        'install',
        '-g',
        '--prefix',
        `${HOME}/.local`,
        '@openai/codex',
        '--no-audit',
        '--no-fund',
      ]);
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin'));
    },
  ));

test('codex without a usable npm says Node.js is missing', () =>
  withMacRunner({ present: ['/usr/local/bin/node'] }, async ({ runner }) => {
    const run = await runItems(runner, ['codex']);
    assert.equal(itemOf(run, 'codex').status, 'failed');
    assert.equal(itemOf(run, 'codex').reason, 'NODE_MISSING');
  }));

// --- Paseo

/** hdiutil "attaches" an image holding the given entries; ditto "copies" a folder. */
const diskImage =
  (...inside) =>
  (request, name, pc) => {
    if (name === 'hdiutil' && request.args[0] === 'attach') {
      for (const entry of inside) pc.add(`${request.args.at(-1)}/${entry}`);
      return ok();
    }
    if (name === 'ditto') {
      pc.add(`${request.args[1]}/Contents/MacOS/Paseo`);
      return ok();
    }
    return undefined;
  };

test('paseo: the disk image is hashed, attached read only, copied to ~/Applications and detached', () =>
  withMacRunner(
    { on: diskImage('Paseo.app/Contents/MacOS/Paseo', 'Applications') },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['paseo']);
      assert.equal(itemOf(run, 'paseo').status, 'done');
      assert.deepEqual(mac.downloads, [
        'https://api.github.com/repos/getpaseo/paseo/releases/latest',
        LATEST_URLS.paseo,
      ]);
      const [attach, detach] = mac.named('hdiutil');
      assert.equal(attach.program, '/usr/bin/hdiutil');
      assert.deepEqual(attach.args.slice(2, 6), [
        '-nobrowse',
        '-readonly',
        '-noautoopen',
        '-mountpoint',
      ]);
      const mount = attach.args.at(-1);
      assert.deepEqual(detach.args, ['detach', mount]);
      const [ditto] = mac.named('ditto');
      assert.equal(ditto.args[0], `${mount}/Paseo.app`);
      assert.match(ditto.args[1], /^\/Users\/tester\/Applications\/Paseo\.app\.installing-/);
      assert.equal(mac.has(`${APPS}/Paseo.app/Contents/MacOS/Paseo`), true);
      assert.equal(mac.has(ditto.args[1]), false);
      assert.equal(mac.has(attach.args[1]), false);
      // Paseo is never started and nothing asks for a password.
      assert.equal(
        mac.calls.some((call) => /open|sudo|osascript/.test(call.program)),
        false,
      );
    },
  ));

test('paseo: a failed copy still detaches the image and leaves no half app', () =>
  withMacRunner(
    {
      on: (request, name, pc) => {
        if (name === 'ditto') {
          pc.add(`${request.args[1]}/Contents/half`);
          return exit(1);
        }
        return diskImage('Paseo.app/Contents/MacOS/Paseo')(request, name, pc);
      },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['paseo']);
      assert.equal(itemOf(run, 'paseo').status, 'failed');
      assert.equal(mac.named('hdiutil').at(-1).args[0], 'detach');
      assert.equal(mac.has(`${APPS}/Paseo.app`), false);
      assert.equal(mac.has(mac.named('ditto')[0].args[1]), false);
    },
  ));

test('paseo: a cancel while the app is copied still detaches the image, by force when it must', () => {
  let running;
  return withMacRunner(
    {
      on: async (request, name, pc) => {
        if (name === 'ditto') {
          await running.cancel();
          return { ...exit(null), cancelled: true };
        }
        if (name === 'hdiutil' && request.args[0] === 'detach')
          return request.args.includes('-force') ? ok() : exit(16, 'Resource busy');
        return diskImage('Paseo.app/Contents/MacOS/Paseo')(request, name, pc);
      },
    },
    async ({ runner, mac }) => {
      running = runner;
      const run = await runItems(runner, ['paseo']);
      assert.equal(itemOf(run, 'paseo').reason, 'CANCELLED');
      const calls = mac.named('hdiutil');
      for (const { env } of calls) assert.equal(env.CLAUDECODE, undefined);
      const [attach, ...detach] = calls.map((call) => call.args);
      const mount = attach.at(-1);
      assert.deepEqual(detach, [
        ['detach', mount],
        ['detach', mount, '-force'],
      ]);
      for (const left of [mount, attach[1], `${APPS}/Paseo.app`])
        assert.equal(mac.has(left), false, left);
    },
  );
});

test('paseo: a download that does not match its hash is never attached', () =>
  withMacRunner(
    { fetch: async (url) => new Response(latestAnswer(url) ?? 'tampered') },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['paseo']);
      assert.equal(itemOf(run, 'paseo').reason, 'HASH_MISMATCH');
      assert.equal(mac.named('hdiutil').length, 0);
    },
  ));

test('a Paseo in /Applications counts as installed', async () => {
  const pc = fakeMac({ present: ['/Applications/Paseo.app/Contents/MacOS/Paseo'] });
  const report = await runChecks(pc.check, [macItem('paseo')]);
  assert.equal(report.results[0].status, 'installed');
});

const SETTINGS_OFF = `${JSON.stringify(
  {
    version: 1,
    settings: { daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false } },
    migrations: { daemonStopOnQuitDefaultApplied: true },
  },
  null,
  2,
)}\n`;

test('paseo-settings: turned on in the macOS file while Paseo is closed, with a backup', () =>
  withMacRunner(
    {
      present: [`${APPS}/Paseo.app/Contents/MacOS/Paseo`],
      files: { [PASEO_SETTINGS]: SETTINGS_OFF },
    },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['paseo-settings']);
      assert.equal(itemOf(run, 'paseo-settings').status, 'done');
      const written = JSON.parse(mac.text(PASEO_SETTINGS));
      assert.equal(written.settings.daemon.keepRunningAfterQuit, true);
      assert.equal(written.settings.daemon.manageBuiltInDaemon, true);
      assert.equal(mac.text(`${PASEO_SETTINGS}.accountswitch-bak`), SETTINGS_OFF);
      assert.deepEqual(mac.named('pgrep')[0].args, ['-x', 'Paseo']);
    },
  ));

test('paseo-settings: nothing is written while Paseo runs, or when pgrep cannot say', async () => {
  for (const [options, reason] of [
    [{ running: ['Paseo'] }, 'PASEO_RUNNING'],
    [{ on: (request, name) => (name === 'pgrep' ? exit(2) : undefined) }, 'PASEO_STATE_UNKNOWN'],
  ])
    await withMacRunner(
      {
        present: [`${APPS}/Paseo.app/Contents/MacOS/Paseo`],
        files: { [PASEO_SETTINGS]: SETTINGS_OFF },
        ...options,
      },
      async ({ runner, mac }) => {
        const run = await runItems(runner, ['paseo-settings']);
        assert.equal(itemOf(run, 'paseo-settings').status, 'needs-user');
        assert.equal(itemOf(run, 'paseo-settings').reason, reason);
        assert.equal(mac.text(PASEO_SETTINGS), SETTINGS_OFF);
      },
    );
});

// --- Design System

const DESIGN_APP = 'Design System.app';
const DESIGN_DMG =
  'https://github.com/hongikarchi/design-system/releases/download/v0.10.0/DesignSystem.dmg';
const designInfo = (version) =>
  `<key>CFBundleIdentifier</key><string>com.hongikarchi.design-system</string>
   <key>CFBundleShortVersionString</key><string>${version}</string>`;
const designMac = {
  present: ['/usr/bin/git'],
  fetch: async (url) => {
    if (url === DESIGN_DMG) return new Response(PRETEND_DOWNLOAD);
    if (url !== 'https://api.github.com/repos/hongikarchi/design-system/releases/latest')
      throw new Error(`unexpected address ${url}`);
    const digest = `sha256:${createHash('sha256').update(PRETEND_DOWNLOAD).digest('hex')}`;
    return Response.json({
      tag_name: 'v0.10.0',
      assets: [{ name: 'DesignSystem.dmg', browser_download_url: DESIGN_DMG, digest }],
    });
  },
  on: ({ args }, name, pc) => {
    if ((name === 'hdiutil' && args[0] === 'attach') || name === 'ditto') {
      const app = name === 'ditto' ? args[1] : `${args.at(-1)}/${DESIGN_APP}`;
      pc.add(`${app}/Contents/MacOS/DesignSystem`);
      pc.files.write(`${app}/Contents/Info.plist`, designInfo('0.10.0'));
      return ok();
    }
  },
};

test('Design System installs in the user applications folder from the verified disk image', () =>
  withMacRunner(designMac, async ({ runner, mac }) => {
    const run = await runItems(runner, ['design-system']);
    assert.equal(itemOf(run, 'design-system').status, 'done');
    assert.equal(mac.text(`${APPS}/${DESIGN_APP}/Contents/Info.plist`), designInfo('0.10.0'));
    assert.equal(mac.named('hdiutil').at(-1).args[0], 'detach');
  }));

test('Design System on Mac: an older one has news', () =>
  withMacRunner(
    {
      ...designMac,
      present: [...designMac.present, `/Applications/${DESIGN_APP}/Contents/MacOS/DesignSystem`],
      files: { [`/Applications/${DESIGN_APP}/Contents/Info.plist`]: designInfo('0.9.0') },
    },
    async ({ mac, directory }) => {
      const service = await setupOn(mac, directory);
      try {
        await service.check();
        assert.deepEqual(await service.updates(), [
          { id: 'design-system', installed: '0.9.0', latest: '0.10.0', ours: true },
        ]);
      } finally {
        await service.close();
      }
    },
  ));

for (const scenario of [
  'in place',
  'running',
  'not known whether it runs',
  'started during download',
  'rename fails',
]) {
  test(`Design System update on Mac: ${scenario}`, () => {
    const app = `/Applications/${DESIGN_APP}`;
    const info = `${app}/Contents/Info.plist`;
    return withMacRunner(
      {
        ...designMac,
        on(request, name, pc) {
          if (scenario === 'started during download' && name === 'ditto')
            pc.running.add('DesignSystem');
          if (scenario === 'not known whether it runs' && name === 'pgrep') return exit(2);
          return designMac.on(request, name, pc);
        },
        present: [...designMac.present, `${app}/Contents/MacOS/DesignSystem`],
        files: { [info]: designInfo('0.9.0') },
        running: scenario === 'running' ? ['DesignSystem'] : [],
      },
      async ({ runner, mac }) => {
        const rename = mac.files.rename;
        if (scenario === 'rename fails')
          mac.files.rename = (from, to) => {
            if (to === app && from.includes('.installing-')) throw new Error('rename failed');
            rename(from, to);
          };
        await runner.start({ mode: 'check', items: ['design-system'], update: true });
        await until(() => runner.progress().phase !== 'running');
        const item = itemOf(runner.progress(), 'design-system');
        assert.deepEqual(mac.named('pgrep')[0].args, ['-x', 'DesignSystem']);
        const isKnown = scenario !== 'not known whether it runs';
        if (!isKnown || scenario === 'running' || scenario === 'started during download') {
          assert.equal(item.reason, isKnown ? 'IN_USE' : 'IN_USE_UNKNOWN');
          const downloads = scenario === 'started during download';
          assert.equal(mac.named('hdiutil').length, downloads ? 2 : 0);
          assert.equal(
            mac.calls.some((call) => /kill/.test(call.program)),
            false,
          );
        } else {
          assert.equal(item.status, scenario === 'in place' ? 'done' : 'failed');
        }
        assert.equal(mac.text(info), designInfo(scenario === 'in place' ? '0.10.0' : '0.9.0'));
        assert.equal(mac.has(`${APPS}/${DESIGN_APP}`), false);
        // Neither the old app nor the new one is left under another name.
        for (const folder of [APPS, '/Applications'])
          for (const name of ['.installing-', '.previous-'])
            assert.equal(
              [...mac.files.store.keys()].some((it) =>
                it.startsWith(`${folder}/${DESIGN_APP}${name}`),
              ),
              false,
            );
      },
    );
  });
}

// --- The terminal PATH

test('the shell profile is .zshrc for zsh, and for bash the file bash already reads', () => {
  const none = () => false;
  assert.equal(profileFile({ SHELL: '/bin/zsh' }, HOME, none), ZSHRC);
  assert.equal(profileFile({}, HOME, none), ZSHRC);
  assert.equal(profileFile({ SHELL: '/bin/zsh', ZDOTDIR: '/z' }, HOME, none), '/z/.zshrc');
  assert.equal(profileFile({ SHELL: '/bin/bash' }, HOME, none), `${HOME}/.bash_profile`);
  assert.equal(
    profileFile({ SHELL: '/bin/bash' }, HOME, (path) => path === `${HOME}/.profile`),
    `${HOME}/.profile`,
  );
  assert.equal(profileFile({ SHELL: '/opt/homebrew/bin/fish' }, HOME, none), undefined);
});

test('the block names folders with $HOME, and is read back the same', () => {
  const line = profileLine([BIN, `${NODE}/bin`, '/opt/tools/bin'], HOME);
  assert.equal(line, 'export PATH="$PATH:$HOME/.local/bin:$HOME/.local/node/bin:/opt/tools/bin"');
  const text = `# mine\n${PROFILE_START}\n${line}\n${PROFILE_END}\n`;
  assert.deepEqual(profileFolders(text, HOME), [BIN, `${NODE}/bin`, '/opt/tools/bin']);
  assert.deepEqual(profileFolders('export PATH="$PATH:/elsewhere"', HOME), []);
  assert.deepEqual(profileFolders(undefined, HOME), []);
});

test('a folder that would mean something to the shell is refused, not quoted', () => {
  for (const folder of ['/a/$(rm -rf x)', '/a/`x`', '/a/"b', '/a\\b', 'relative/bin', '/a:b'])
    assert.throws(() => profileLine([folder], HOME), /PROFILE_FOLDER_UNSAFE/, folder);
});

test('a folder is on the terminal PATH through the login PATH or through the block', () => {
  assert.equal(onTerminalPath(BIN, `/usr/bin:${BIN}/`, undefined, HOME), true);
  assert.equal(onTerminalPath(BIN, '/usr/bin', BLOCK('$HOME/.local/bin'), HOME), true);
  assert.equal(onTerminalPath(BIN, '/usr/bin', BLOCK('$HOME/.local/node/bin'), HOME), false);
  assert.equal(onTerminalPath(BIN, '/usr/bin', `# ${BIN}\n`, HOME), false);
});

test('env: missing until the profile names ~/.local/bin; the run adds it after what is there', () =>
  withMacRunner({ files: { [ZSHRC]: 'alias ll="ls -l"\n' } }, async ({ runner, mac }) => {
    const before = await runChecks(mac.check, [macItem('env')]);
    assert.equal(before.results[0].status, 'missing');
    assert.deepEqual(before.results[0].parts, [
      { id: 'user-path', label: '프로그램 경로', ok: false },
    ]);
    const run = await runItems(runner, ['env']);
    assert.equal(itemOf(run, 'env').status, 'done');
    assert.match(itemOf(run, 'env').message, /새로 여는 터미널/);
    assert.equal(mac.text(ZSHRC), `alias ll="ls -l"\n\n${BLOCK('$HOME/.local/bin')}`);
    assert.equal(mac.text(`${ZSHRC}.accountswitch-bak`), 'alias ll="ls -l"\n');
    assert.equal(mac.calls.length, 0);
  }));

test(
  'env: a profile that is written again keeps its mode, also through a link',
  {
    skip:
      (process.platform === 'win32' && 'modes') ||
      (engine === 'rust' && 'its own writes are tested in files.rs'),
  },
  () =>
    withMacRunner({ files: { [ZSHRC]: '' } }, async ({ runner, mac }) => {
      const folder = mkdtempSync(join(tmpdir(), 'accountswitch-profile-'));
      try {
        const [kept, link] = [join(folder, 'kept'), join(folder, '.zshrc')];
        writeFileSync(kept, 'a\n');
        chmodSync(kept, 0o600);
        symlinkSync('kept', link);
        const real = (path) => path.replace(ZSHRC, link);
        for (const name of ['read', 'write', 'copy']) {
          const pretend = mac.files[name];
          mac.files[name] = (path, ...rest) =>
            path.startsWith(ZSHRC)
              ? realInstallFiles[name](real(path), ...(name === 'copy' ? rest.map(real) : rest))
              : pretend(path, ...rest);
        }
        const run = await runItems(runner, ['env']);
        assert.equal(itemOf(run, 'env').status, 'done');
        assert.equal(readFileSync(kept, 'utf8'), `a\n\n${BLOCK('$HOME/.local/bin')}`);
        assert.equal(statSync(kept).mode & 0o7777, 0o600);
        assert.equal(statSync(link + '.accountswitch-bak').mode & 0o7777, 0o600);
        assert.ok(lstatSync(link).isSymbolicLink());
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }),
);

test('env: a second run writes nothing, and a later folder joins the same block', () =>
  withMacRunner(
    { files: { [ZSHRC]: BLOCK('$HOME/.local/bin') }, on: unpackingNode },
    async ({ runner, mac }) => {
      const run = await runItems(runner, ['env']);
      assert.equal(itemOf(run, 'env').status, 'done');
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin'));
      assert.equal(mac.text(`${ZSHRC}.accountswitch-bak`), undefined);
      await runItems(runner, ['node']);
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin:$HOME/.local/node/bin'));
      assert.equal(mac.text(ZSHRC).split(PROFILE_START).length, 2);
    },
  ));

function unpackingNode(request, name, pc) {
  return unpacking('bin/node')(request, name, pc);
}

test('env: installed without any write when the login PATH already has the folder', () =>
  withMacRunner({ startPath: `${BIN}:${START_PATH}` }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['env']);
    assert.equal(itemOf(run, 'env').status, 'done');
    assert.equal(mac.text(ZSHRC), undefined);
  }));

test('env: a profile with broken markers, or that is not UTF-8 text, is left alone', async () => {
  for (const content of [
    `${PROFILE_START}\n${PROFILE_START}\n`,
    Buffer.from([0xff, 0xfe, 0x41, 0]),
  ])
    await withMacRunner({ files: { [ZSHRC]: content } }, async ({ runner, mac }) => {
      const run = await runItems(runner, ['env']);
      assert.equal(itemOf(run, 'env').status, 'needs-user');
      assert.equal(itemOf(run, 'env').reason, 'PROFILE_OPEN');
      assert.deepEqual(mac.files.store.get(ZSHRC), Buffer.from(content));
    });
});

test('env: bash gets the file it reads, and an unknown shell gets nothing written', async () => {
  await withMacRunner(
    { shell: '/bin/bash', files: { [`${HOME}/.profile`]: '# mine\n' } },
    async ({ runner, mac }) => {
      await runItems(runner, ['env']);
      assert.equal(mac.text(`${HOME}/.profile`), `# mine\n\n${BLOCK('$HOME/.local/bin')}`);
      assert.equal(mac.text(`${HOME}/.bash_profile`), undefined);
    },
  );
  await withMacRunner({ shell: '/opt/homebrew/bin/fish' }, async ({ runner, mac }) => {
    const run = await runItems(runner, ['env']);
    assert.equal(itemOf(run, 'env').status, 'needs-user');
    assert.equal(itemOf(run, 'env').reason, 'SHELL_UNKNOWN');
    assert.match(itemOf(run, 'env').message, /\.local\/bin/);
    assert.equal(mac.files.store.size > 0, true);
    assert.equal(
      [...mac.files.store.keys()].some((path) => path.startsWith(`${HOME}/.`)),
      false,
    );
  });
});

test('a check never writes the profile, whatever it finds', async () => {
  const pc = fakeMac({ present: [`${BIN}/uv`, `${BIN}/uvx`] });
  await runChecks(pc.check);
  assert.equal(pc.files.store.size, 0);
});

// --- The whole run, and the log

test('a run on an empty Mac goes in catalog order and holds back what waits for the user', () =>
  withMacRunner(
    {
      developerTools: false,
      on: (request, name, pc) => {
        if (name === 'tar') {
          const folder = request.args[3];
          for (const file of ['bin/gh', 'bin/node', 'lib/node_modules/npm/bin/npm-cli.js'])
            pc.add(`${folder}/${file}`);
          return ok();
        }
        if (name === 'sh') {
          pc.add(`${BIN}/uv`);
          pc.add(`${BIN}/uvx`);
        }
        if (name === 'uv' && request.args[0] === 'python') pc.add(`${BIN}/python3.13`);
        if (name === 'uv' && request.args[0] === 'pip')
          for (const package_ of request.args.slice(5)) pc.packages.add(package_);
        if (name === 'bash') pc.add(`${BIN}/claude`);
        if (name === 'node' && request.args.includes('install')) pc.add(`${BIN}/codex`);
        return undefined;
      },
    },
    async ({ runner, mac }) => {
      const ids = ['git', 'gh', 'node', 'uv', 'python', 'env', 'py-packages', 'claude', 'codex'];
      const run = await runItems(runner, ids, 'auto');
      assert.equal(run.phase, 'finished');
      assert.deepEqual(
        run.items.map((item) => [item.id, item.status]),
        [
          ['git', 'needs-user'],
          ['gh', 'done'],
          ['node', 'done'],
          ['uv', 'done'],
          ['python', 'done'],
          ['env', 'done'],
          ['py-packages', 'done'],
          ['claude', 'done'],
          ['codex', 'done'],
        ],
      );
      assert.equal(mac.text(ZSHRC), BLOCK('$HOME/.local/bin:$HOME/.local/node/bin'));
      // The Node just installed runs npm, found through the engine's own PATH.
      const npm = mac.named('node').find((call) => call.args.includes('install'));
      assert.equal(npm.program, `${NODE}/bin/node`);
      assert.match(npm.env.PATH, /\.local\/node\/bin/);
      assert.doesNotMatch(mac.log(), new RegExp(SECRET));
      assert.match(mac.log(), /gh: done/);
    },
  ));

// --- The page, from the macOS catalog

test('the page offers the cards and installs only what the chosen programs need on macOS', async () => {
  assert.equal(hasPrograms(mac), true);
  assert.deepEqual(
    cardGroups(mac).map((group) => group.id),
    ['claude', 'codex', 'figma', 'kordoc', 'paseo', 'ego', 'design-system'],
  );
  assert.deepEqual([...initialPicks(mac)], ['paseo', 'ego']);
  const report = await runChecks(fakeMac({ developerTools: false }).check);
  // Claude Code and Paseo picked: the base group comes along, Codex CLI does not.
  const picked = missingItems(mac, report, new Set(['claude', 'paseo']));
  assert.deepEqual(
    [...picked],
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
      'claude',
      'paseo',
      'paseo-settings',
      // Last, and without being picked (#216, ADR-032).
      'ai-settings',
    ],
  );
  assert.equal(picked.has('codex'), false);
});

// --- The Mac window

test('the Mac window asks before quitting during a run, and not when macOS itself quits', () => {
  const read = (name) =>
    readFileSync(
      new URL(`../src/desktop/mac/Sources/AccountSwitch/${name}`, import.meta.url),
      'utf8',
    );
  const guard = read('QuitGuard.swift');
  assert.match(guard, /"setup-running"/);
  assert.match(guard, /markerExists && ownEngineRunning && !systemQuit/);
  assert.match(guard, /설치가 아직 진행 중입니다/);
  for (const reason of ['kAELogOut', 'kAEReallyLogOut', 'kAERestart', 'kAEShutDown'])
    assert.match(guard, new RegExp(reason));
  const delegate = read('AppDelegate.swift');
  assert.match(delegate, /func applicationShouldTerminate/);
  assert.match(delegate, /QuitGuard\.shouldAsk\(/);
  assert.match(
    delegate,
    /quitting = mayStopEngine\(QuitGuard\.question, QuitGuard\.quit, systemQuit/,
  );
  assert.match(delegate, /return quitting \? \.terminateNow : \.terminateCancel/);
  // So does changing the engine, which stops it too.
  const asks =
    'guard mayStopEngine(QuitGuard.engineQuestion, QuitGuard.changeEngine) else { return }';
  assert.ok(delegate.includes(asks));
  // Staying is the default button: it is added first.
  assert.ok(
    delegate.indexOf('addButton(withTitle: QuitGuard.stay)') <
      delegate.indexOf('addButton(withTitle: goOn)'),
  );
  assert.match(read('Engine.swift'), /var runningOwn: Bool \{ !attached && /);
  // The developer folder is only read here, by the test's own fake.
  assert.equal(TOOLS.startsWith('/Library/'), true);
});
