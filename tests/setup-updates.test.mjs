// SPEC 3.13: newer versions of installed programs, found after a check and shown on their rows.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { inUseMessage, whatToClose } from '../src/core/setup/install-in-use.ts';
import { isInside } from '../src/core/setup/updates.ts';
import { isNewer, plainVersion } from '../src/core/setup/versions.ts';
import { newsById, runRequest, updatable } from '../src/ui/setup/setup-logic.ts';
import {
  checkSummary,
  isSettled,
  runOutcome,
  stepFromCheck,
  stepFromRun,
} from '../src/ui/setup/setup-sentences.ts';
import { parseUpdates } from '../src/ui/setup/setup-answers.ts';
import { setupOn } from './helpers/engine/runs.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import {
  APPDATA,
  BIN,
  exit,
  fakePc,
  itemOf,
  LATEST,
  latestAnswer,
  ok,
  PRETEND_INSTALLER,
  PROGRAMS,
  until,
} from './helpers/setup-install-helpers.mjs';
import { catalog, catalogFor } from './helpers/setup-facts.mjs';

const { test } = engineTests();
const WITH_NEWS = [
  'git',
  'gh',
  'node',
  'wrangler',
  'vercel',
  'uv',
  'codex',
  'design-system',
  'knowthings',
];

// --- Versions

test('git’s own version text and the name of its installer read as the same version', () => {
  assert.equal(plainVersion('2.56.1.windows.2'), '2.56.1.2');
  assert.equal(plainVersion('2.56.1.windows.1'), '2.56.1');
  assert.equal(plainVersion('v24.24.0'), '24.24.0');
  for (const text of [undefined, '', '24', '2.56', '1.2.3-beta.1', '1.2.3.4.5', 'latest', 'x1.2.3'])
    assert.equal(plainVersion(text), undefined, String(text));
});

test('newer is compared number by number, and never guessed', () => {
  for (const [latest, installed] of [
    ['2.56.1.2', '2.54.0.windows.1'],
    ['2.56.1.2', '2.56.1.windows.1'],
    ['2.106.1', '2.92.0'],
    ['0.10.0', '0.9.9'],
  ])
    assert.equal(isNewer(latest, installed), true, `${latest} over ${installed}`);
  for (const [latest, installed] of [
    ['2.56.1', '2.56.1.windows.1'],
    ['2.56.1.2', '2.56.1.windows.2'],
    ['2.56.1', '2.56.1.windows.2'],
    ['1.0.0', '1.0.1'],
    ['2.0.0-rc.1', '1.0.0'],
    ['2.0.0', '1.0.0-alpha.3'],
    [undefined, '1.0.0'],
    ['1.0.0', undefined],
  ])
    assert.equal(isNewer(latest, installed), false, `${latest} over ${installed}`);
});

test('a folder holds what is under it, in any letter case, and not its namesake', () => {
  assert.equal(isInside('c:\\program files\\GIT\\cmd\\git.exe', 'C:\\Program Files\\Git'), true);
  assert.equal(isInside('C:\\Program Files\\GitHub CLI\\gh.exe', 'C:\\Program Files\\Git'), false);
  assert.equal(isInside('D:\\Git\\git.exe', 'C:\\Git'), false);
});

// --- The catalog

test('only Design System offers updates on both platforms', () => {
  const ids = (items) => items.filter((item) => item.update).map((item) => item.id);
  assert.deepEqual(ids(catalog.items).sort(), [...WITH_NEWS].sort());
  assert.deepEqual(ids(catalogFor('darwin').items), ['design-system']);
});

test('the lookups pass the host list, and nothing beside them does', () => {
  for (const url of [
    'https://registry.npmjs.org/@openai/codex/latest',
    'https://registry.npmjs.org/wrangler/latest',
    'https://registry.npmjs.org/vercel/latest',
    'https://api.github.com/repos/astral-sh/uv/releases/latest',
  ])
    assert.equal(isAllowedDownload(url), true, url);
  for (const url of [
    'https://registry.npmjs.org/wrangler',
    'https://registry.npmjs.org/left-pad/latest',
    'https://registry.npmjs.org/wrangler/-/wrangler-4.0.0.tgz',
    'https://api.github.com/repos/astral-sh/uv/releases',
  ])
    assert.equal(isAllowedDownload(url), false, url);
});

// --- The lookups

const PRESENT = [
  `${PROGRAMS}\\Git\\cmd\\git.exe`,
  `${PROGRAMS}\\GitHub CLI\\gh.exe`,
  `${PROGRAMS}\\nodejs\\node.exe`,
  `${BIN}\\uv.exe`,
  `${BIN}\\uvx.exe`,
  `${APPDATA}\\npm\\codex.cmd`,
  `${APPDATA}\\npm\\wrangler.cmd`,
  `${APPDATA}\\npm\\vercel.cmd`,
];
const npm = (version) => JSON.stringify({ name: 'x', version });
const ANSWERS = {
  'https://registry.npmjs.org/@openai/codex/latest': npm('0.60.0'),
  'https://registry.npmjs.org/wrangler/latest': npm('4.173.1'),
  'https://registry.npmjs.org/vercel/latest': npm('69.2.0'),
  'https://api.github.com/repos/astral-sh/uv/releases/latest': JSON.stringify({
    tag_name: '0.13.15',
  }),
};

/** A pretend PC with every program, and publishers that answer `answers` first. */
async function withUpdates(
  {
    answers = {},
    present = PRESENT,
    env = {},
    versions = {},
    inUse = () => [],
    on = () => undefined,
  },
  body,
) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-updates-'));
  const asked = [];
  let clock = new Date('2026-12-14T00:00:00Z').getTime();
  const pc = fakePc({
    present,
    now: () => new Date(clock),
    on: (request, name, machine) => {
      // The look for programs in use answers lines of programs, another text, or an exit code.
      if (name === 'powershell' && request.env?.ACCOUNTSWITCH_PATHS) {
        const lines = inUse(request, machine);
        if (typeof lines === 'number') return exit(lines);
        return ok(typeof lines === 'string' ? lines : JSON.stringify(lines));
      }
      return on(request, name, machine);
    },
    fetch: async (url) => {
      asked.push(url);
      const answer = answers[url] ?? ANSWERS[url] ?? latestAnswer(url);
      if (answer instanceof Error) throw answer;
      if (answer?.to) return new Response(null, { status: 302, headers: { Location: answer.to } });
      if (/\.(msi|exe)$/.test(url)) return new Response(PRETEND_INSTALLER);
      return answer === undefined ? new Response('', { status: 404 }) : new Response(answer);
    },
  });
  Object.assign(pc.env, env);
  Object.assign(pc.versions, { gh: 'gh version 2.50.0 (2026-01-01)', ...versions });
  const service = await setupOn(pc, directory);
  const wait = (minutes) => (clock += minutes * 60_000);
  try {
    await body({ service, pc, asked, wait, answers, directory });
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
}
const SUMS_24 = 'https://nodejs.org/dist/v24.22.3/SHASUMS256.txt';
const NODE_24 = { [SUMS_24]: `${'a'.repeat(64)}  node-v24.22.3-x64.msi` };

test('only what is older is news, and Node stays in its major version', () =>
  withUpdates({ answers: NODE_24 }, async ({ service }) => {
    await service.check();
    const news = await service.updates();
    assert.deepEqual(
      news.map(({ id, installed, latest, ours }) => [id, installed, latest, ours]),
      [
        ['git', '2.50.0', LATEST.git, true],
        ['gh', '2.50.0', LATEST.gh, true],
        // The newest LTS of all is another major version.
        ['node', '24.22.1', '24.22.3', true],
        // wrangler is at its newest.
        ['vercel', '69.1.0', '69.2.0', true],
        ['uv', '0.9.0', '0.13.15', true],
        ['codex', '0.50.0', '0.60.0', true],
      ],
    );
  }));

test('a check asks nobody, and without a check there is nothing to look up', () =>
  withUpdates({ answers: NODE_24 }, async ({ service, asked }) => {
    assert.deepEqual(await service.updates(), []);
    await service.check();
    assert.deepEqual(asked, []);
  }));

test('what is not installed is not looked up', () =>
  withUpdates({ present: [`${BIN}\\uv.exe`, `${BIN}\\uvx.exe`] }, async ({ service, asked }) => {
    await service.check();
    assert.deepEqual(
      (await service.updates()).map((news) => news.id),
      ['uv'],
    );
    assert.deepEqual(asked, ['https://api.github.com/repos/astral-sh/uv/releases/latest']);
  }));

test('an answer is kept six hours, or ten minutes when the user asks again', () =>
  withUpdates({ answers: NODE_24 }, async ({ service, asked, wait }) => {
    await service.check();
    await service.updates();
    const once = asked.length;
    await service.updates({ fresh: true });
    wait(5 * 60);
    await service.updates();
    assert.equal(asked.length, once);
    await service.updates({ fresh: true });
    assert.equal(asked.length, once * 2);
    wait(6 * 60 + 1);
    await service.updates();
    assert.equal(asked.length, once * 3);
  }));

test('a lookup that fails shows nothing, is logged, and is not repeated at once', () =>
  withUpdates(
    {
      present: PRESENT.filter((path) => /uv|npm/.test(path)),
      answers: {
        'https://registry.npmjs.org/@openai/codex/latest': new Error('offline'),
        'https://registry.npmjs.org/vercel/latest': '<html>',
        'https://api.github.com/repos/astral-sh/uv/releases/latest': JSON.stringify({
          tag_name: 'nightly',
        }),
      },
    },
    async ({ service, pc, asked, wait, answers }) => {
      await service.check();
      assert.deepEqual(await service.updates(), []);
      const log = pc.log();
      assert.match(log, /^\[\d\d:\d\d:\d\d\] codex: 새 버전 확인 실패 \(DOWNLOAD_FAILED\)$/m);
      assert.match(log, /uv: 새 버전 확인 실패 \(LATEST_UNKNOWN\)/);
      assert.match(log, /vercel: 새 버전 확인 실패 \(LATEST_UNKNOWN\)/);
      const once = asked.length;
      await service.updates({ fresh: true });
      assert.equal(asked.length, once);
      wait(11);
      delete answers['https://registry.npmjs.org/vercel/latest'];
      assert.deepEqual(
        (await service.updates()).map((news) => news.id),
        ['vercel'],
      );
    },
  ));

const CODEX = 'https://registry.npmjs.org/@openai/codex/latest';
const UV = 'https://api.github.com/repos/astral-sh/uv/releases/latest';
const VERCEL = 'https://registry.npmjs.org/vercel/latest';
const ONLY_CODEX = { present: [`${APPDATA}\\npm\\codex.cmd`] };

test('a redirect to an address of the host list is followed', () => {
  const asset = 'https://release-assets.githubusercontent.com/uv.json?part=1';
  const answers = { [UV]: { to: asset }, [asset]: ANSWERS[UV], [CODEX]: { to: '/vercel/latest' } };
  const present = [...ONLY_CODEX.present, `${BIN}\\uv.exe`, `${BIN}\\uvx.exe`];
  return withUpdates({ present, answers }, async ({ service, asked }) => {
    await service.check();
    assert.deepEqual(
      (await service.updates()).map(({ id, latest }) => [id, latest]),
      [
        ['uv', '0.13.15'],
        ['codex', '69.2.0'],
      ],
    );
    assert.deepEqual(asked.sort(), [UV, asset, CODEX, VERCEL].sort());
  });
});

test('nobody is asked at an address that is not on it, and no more than five redirects are followed', () => {
  const beside = [
    'https://example.com/vercel/latest',
    'https://registry.npmjs.org.example.com/vercel/latest',
    'http://registry.npmjs.org/vercel/latest',
    'https://registry.npmjs.org:8443/vercel/latest',
    'https://name@registry.npmjs.org/vercel/latest',
    // What GitHub answers for a repository that has another name now.
    'https://api.github.com/repositories/1/releases/latest',
    '/left-pad/latest',
  ];
  return withUpdates(ONLY_CODEX, async ({ service, pc, asked, wait, answers }) => {
    await service.check();
    const lookUp = async (to) => {
      asked.length = 0;
      answers[CODEX] = { to };
      assert.deepEqual(await service.updates(), [], to);
      wait(11);
      const reasons = [...pc.log().matchAll(/codex: 새 버전 확인 실패 \((\w+)\)/g)];
      return reasons.at(-1)[1];
    };
    for (const to of beside) {
      assert.equal(await lookUp(to), 'DOWNLOAD_BLOCKED', to);
      assert.deepEqual(asked, [CODEX], to);
    }
    assert.equal(await lookUp(CODEX), 'DOWNLOAD_FAILED');
    assert.deepEqual(asked, Array(6).fill(CODEX));
  });
});

test('an installer without a hash, or that is somewhere else, is no news', () => {
  const changed = (repository, change) => {
    const url = `https://api.github.com/repos/${repository}/releases/latest`;
    const answer = JSON.parse(latestAnswer(url));
    Object.assign(answer.assets[1], change);
    return { [url]: JSON.stringify(answer) };
  };
  return withUpdates(
    {
      answers: {
        ...changed('git-for-windows/git', { digest: null }),
        ...changed('cli/cli', { browser_download_url: 'https://example.com/gh.msi' }),
        [SUMS_24]: `${'a'.repeat(64)}  node-v24.22.3-arm64.msi`,
      },
      present: PRESENT.filter((path) => path.startsWith(PROGRAMS)),
    },
    async ({ service, pc }) => {
      await service.check();
      assert.deepEqual(await service.updates(), []);
      const failed = [...pc.log().matchAll(/(\w+): 새 버전 확인 실패 \(LATEST_UNKNOWN\)/g)];
      assert.deepEqual(failed.map(([, id]) => id).sort(), ['gh', 'git', 'node']);
    },
  );
});

test('a program found elsewhere, and a Node that nvm runs, are news but not ours', async () => {
  const scoop = 'C:\\Windows\\System32\\gh.exe';
  await withUpdates({ present: [scoop] }, async ({ service }) => {
    await service.check();
    assert.deepEqual(
      (await service.updates()).map(({ id, ours }) => [id, ours]),
      [['gh', false]],
    );
  });
  await withUpdates(
    {
      present: [`${PROGRAMS}\\nodejs\\node.exe`],
      answers: NODE_24,
      env: { NVM_SYMLINK: `${PROGRAMS}\\nodejs` },
    },
    async ({ service }) => {
      await service.check();
      assert.deepEqual(
        (await service.updates()).map(({ id, ours }) => [id, ours]),
        [['node', false]],
      );
    },
  );
});

// --- The page

const git = catalog.items.find((item) => item.id === 'git');
const installed = { id: 'git', status: 'installed', foundVersion: '2.54.0.windows.1' };
const news = { id: 'git', installed: '2.54.0', latest: '2.56.1.2', ours: true };

test('a row with news says both versions, stays installed, and does not fold', () => {
  const plain = stepFromCheck(catalog, git, installed);
  assert.equal(isSettled(plain), true);
  const view = stepFromCheck(catalog, git, installed, { news });
  assert.equal(view.meta, '2.54.0 · 새 버전 2.56.1.2');
  assert.equal(view.node, 'done');
  assert.deepEqual(view.notes, []);
  assert.equal(isSettled(view), false);
  const other = stepFromCheck(catalog, git, installed, { news: { ...news, ours: false } });
  assert.match(other.notes[0].text, /다른 방법으로 설치되어 있습니다/);
  // News changes no count: 완료 still means installed.
  assert.equal(
    checkSummary(catalog, { results: [installed] }, new Set()),
    checkSummary(catalog, { results: [{ ...installed, foundVersion: '2.56.1.2' }] }, new Set()),
  );
});

test('news is only for a program still installed, and an odd answer is no news', () => {
  assert.equal(newsById({ results: [installed] }, [news]).size, 1);
  assert.equal(newsById({ results: [{ ...installed, status: 'missing' }] }, [news]).size, 0);
  assert.equal(newsById(null, [news]).size, 0);
  assert.deepEqual(parseUpdates({ updates: [news] }), [news]);
  for (const answer of [null, 'x', {}, { updates: {} }, { updates: [null, { id: 'git' }] }])
    assert.deepEqual(parseUpdates(answer), []);
});

// --- Updating (a run with `update`)

const hashed = (file) => `${createHash('sha256').update(PRETEND_INSTALLER).digest('hex')}  ${file}`;
const NODE_24_REAL = { [SUMS_24]: hashed('node-v24.22.3-x64.msi') };

/** Runs one update to its end, or to where it waits on a failed item. */
async function update(service, ...items) {
  await service.start({ items, mode: 'check', update: true });
  await until(() => service.progress().phase !== 'running');
  return service.progress();
}
const looks = (pc) => pc.calls.filter((call) => call.env?.ACCOUNTSWITCH_PATHS);
/** The programs an update starts, without the looks and the version checks. */
const started = (pc) =>
  pc.calls.filter(
    (call) =>
      /msiexec|Git-|npm-cli/.test([call.program, ...call.args].join(' ')) ||
      call.args.join(' ') === 'self update',
  );

test('Node: the newest of its major version, told to close nothing, after two looks', () =>
  withUpdates(
    {
      answers: NODE_24_REAL,
      on: (request, name, pc) => {
        if (name === 'msiexec') pc.versions.node = 'v24.22.3';
      },
    },
    async ({ service, pc, directory }) => {
      const run = await update(service, 'node');
      const item = itemOf(run, 'node');
      assert.equal(run.update, true);
      assert.deepEqual([item.status, item.foundVersion], ['done', '24.22.3']);
      assert.equal(item.message, '업데이트했습니다. 전 버전: 24.22.1');
      const [msi] = started(pc);
      assert.match(msi.args[1], /node-v24\.22\.3-x64\.msi$/);
      assert.deepEqual(msi.args.slice(2), ['/passive', '/norestart', 'MSIRMSHUTDOWN=2']);
      assert.equal(looks(pc).length, 2);
      assert.equal(looks(pc)[0].env.ACCOUNTSWITCH_PATHS, `${PROGRAMS}\\nodejs\\`);
      assert.ok(pc.calls.indexOf(looks(pc)[1]) < pc.calls.indexOf(msi));
      // winget would take it to another major version, and is not asked.
      assert.equal(pc.named('winget').length, 0);
      // setup-state.json is about what is installed.
      assert.equal(existsSync(join(directory, 'setup-state.json')), false);
    },
  ));

test('after an update the next check knows it, and it is no news any more', () =>
  withUpdates(
    {
      present: [`${BIN}\\uv.exe`, `${BIN}\\uvx.exe`],
      on: (request, _name, pc) => {
        if (request.args.join(' ') === 'self update') pc.versions.uv = 'uv 0.13.15';
      },
    },
    async ({ service }) => {
      const uv = ({ results }) => results.find(({ id }) => id === 'uv').foundVersion;
      assert.equal(uv(await service.check()), '0.9.0');
      assert.deepEqual(
        (await service.updates()).map(({ id }) => id),
        ['uv'],
      );
      assert.equal(itemOf(await update(service, 'uv'), 'uv').status, 'done');
      assert.equal(uv(await service.check()), '0.13.15');
      assert.deepEqual(await service.updates(), []);
    },
  ));

test('each program by its own way, and nothing but the newest installer with its hash', () =>
  withUpdates(
    {
      present: [...PRESENT, `${PROGRAMS}\\nodejs\\node_modules\\npm\\bin\\npm-cli.js`],
      on: (request, name, pc) => {
        const line = [request.program, ...request.args].join(' ');
        if (line.includes('Git-')) pc.versions.git = `git version ${LATEST.git}.windows.1`;
        if (line.includes('gh_')) pc.versions.gh = `gh version ${LATEST.gh} (x)`;
        if (line.includes('@openai/codex@latest')) pc.versions.codex = 'codex-cli 0.60.0';
        if (line.includes('vercel@latest')) pc.versions.vercel = 'Vercel CLI 69.2.0';
        if (line.endsWith('self update')) pc.versions.uv = 'uv 0.13.15';
        if (line.endsWith('self update') || line.includes('npm-cli')) return ok();
        return undefined;
      },
    },
    async ({ service, pc }) => {
      const run = await update(service, 'git', 'gh', 'vercel', 'uv', 'codex', 'wrangler');
      assert.equal(run.phase, 'finished', JSON.stringify(run.items));
      assert.ok(run.items.every((item) => item.status === 'done'));
      assert.equal(itemOf(run, 'wrangler').message, '이미 최신 버전');
      const [git, gh, vercel, uv, codex, ...rest] = started(pc);
      assert.deepEqual(rest, []);
      assert.match(git.program, /Git-.*-64-bit\.exe$/);
      assert.deepEqual(git.args, ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
      assert.ok(gh.args.includes('MSIRMSHUTDOWN=2'));
      assert.deepEqual(vercel.args.slice(1, 4), ['install', '-g', 'vercel@latest']);
      assert.equal(uv.program, `${BIN}\\uv.exe`);
      assert.ok(codex.args.includes('@openai/codex@latest'));
      // No sign-in is touched, so no account lock is taken.
      assert.equal(pc.insideLock.length, 0);
      assert.equal(pc.named('taskkill').length, 0);
    },
  ));

test('a program in use: nothing is downloaded or run, the row says what to close, the rest goes on', () =>
  withUpdates(
    {
      answers: NODE_24_REAL,
      inUse: (request) =>
        request.env.ACCOUNTSWITCH_PATHS.includes('nodejs')
          ? [
              ['node.exe', 'cmd.exe', 'codex.exe', 'Paseo.exe', 'Paseo.exe'],
              ['node.exe', 'powershell.exe', 'WindowsTerminal.exe'],
              ['node.exe'],
            ]
          : [],
      on: (request, name, pc) => {
        if (request.args.join(' ') !== 'self update') return undefined;
        pc.versions.uv = 'uv 0.13.15';
        return ok();
      },
    },
    async ({ service, pc, asked }) => {
      const run = await update(service, 'node', 'uv');
      const node = itemOf(run, 'node');
      assert.deepEqual([node.status, node.reason], ['needs-user', 'IN_USE']);
      assert.match(node.message, /다음을 끈 뒤 다시 누르세요: Paseo, 터미널\./);
      // The helper is left out of the sentence, and is in the log.
      assert.doesNotMatch(node.message, /node/);
      assert.match(pc.log(), /쓰는 프로그램 Paseo, 터미널, node/);
      assert.match(node.message, /Paseo는 창만 닫지 말고/);
      assert.equal(itemOf(run, 'uv').status, 'done');
      assert.equal(pc.named('msiexec').length, 0);
      assert.ok(!asked.some((url) => url.endsWith('.msi')));
    },
  ));

test('a program that starts during the download stops the installer too', () => {
  let look = 0;
  return withUpdates(
    { answers: NODE_24_REAL, inUse: () => (look++ ? [['node.exe', 'claude.exe']] : []) },
    async ({ service, pc }) => {
      const node = itemOf(await update(service, 'node'), 'node');
      assert.equal(node.reason, 'IN_USE');
      assert.equal(pc.named('msiexec').length, 0);
      assert.ok(![...pc.files.store.keys()].some((path) => path.endsWith('.msi')));
    },
  );
});

test('when Windows does not say what runs, nothing is updated', async () => {
  for (const said of [1, 'no list', {}, [[]]])
    await withUpdates({ inUse: () => said }, async ({ service, pc }) => {
      const uv = itemOf(await update(service, 'uv'), 'uv');
      assert.deepEqual([uv.status, uv.reason], ['needs-user', 'IN_USE_UNKNOWN']);
      assert.deepEqual(started(pc), []);
    });
});

test('a uv that went away since the check is not updated, and the row says so', () =>
  withUpdates(
    {
      inUse: (_request, pc) => {
        pc.drop(`${BIN}\\uv.exe`);
        return [];
      },
    },
    async ({ service, pc }) => {
      const uv = itemOf(await update(service, 'uv'), 'uv');
      assert.deepEqual(
        [uv.status, uv.reason, uv.message],
        ['failed', 'UV_MISSING', 'uv를 찾지 못했습니다.'],
      );
      assert.deepEqual(started(pc), []);
    },
  ));

test('a program installed another way is left alone, also when the engine is asked', () =>
  withUpdates({ present: ['C:\\Windows\\System32\\gh.exe'] }, async ({ service, pc }) => {
    const gh = itemOf(await update(service, 'gh'), 'gh');
    assert.deepEqual([gh.status, gh.reason], ['needs-user', 'OTHER_INSTALL']);
    assert.deepEqual(started(pc), []);
  }));

test('an update that changed nothing, or broke the program, says so and waits', async () => {
  await withUpdates(
    { on: (_r, name) => (name === 'msiexec' ? exit(1603) : undefined) },
    async (t) => {
      const run = await update(t.service, 'gh');
      assert.equal(run.phase, 'waiting');
      assert.equal(itemOf(run, 'gh').reason, 'NOT_UPDATED');
      assert.equal(itemOf(run, 'gh').foundVersion, '2.50.0');
    },
  );
  await withUpdates(
    {
      on: (_request, name, pc) => {
        if (name === 'msiexec') pc.drop(`${PROGRAMS}\\GitHub CLI\\gh.exe`);
      },
    },
    async ({ service }) =>
      assert.equal(itemOf(await update(service, 'gh'), 'gh').reason, 'UPDATE_BROKE'),
  );
});

test('a hash that differs, 아니요 in the permission window and a cancel end an update', async () => {
  await withUpdates({ answers: NODE_24 }, async ({ service, pc }) => {
    assert.equal(itemOf(await update(service, 'node'), 'node').reason, 'HASH_MISMATCH');
    assert.equal(pc.named('msiexec').length, 0);
  });
  await withUpdates(
    { on: (_r, name) => (name === 'msiexec' ? exit(1602) : undefined) },
    async (t) =>
      assert.equal(itemOf(await update(t.service, 'gh'), 'gh').reason, 'ELEVATION_DECLINED'),
  );
  await withUpdates({}, async ({ service }) => {
    await service.start({ items: ['gh', 'uv'], mode: 'check', update: true });
    await service.cancel();
    await until(() => service.progress().phase === 'cancelled');
    assert.match(itemOf(service.progress(), 'uv').message, /업데이트하지 않았습니다/);
  });
});

test('only programs with an update are taken, and never with a replace', () =>
  withUpdates({}, async ({ service }) => {
    for (const request of [
      { items: ['claude'], update: true },
      { items: ['git', 'env'], update: true },
      { items: ['git'], update: true, replace: ['shared-mcp'] },
    ])
      await assert.rejects(service.start({ mode: 'check', ...request }), {
        code: 'INVALID_INPUT',
      });
  }));

test('AccountSwitch’s own engine is in no folder an update replaces', () => {
  const engine =
    'C:\\Users\\tester\\AppData\\Local\\AccountSwitch.App\\current\\engine\\AccountSwitch-engine.exe';
  for (const item of catalog.items.filter((entry) => entry.update)) {
    assert.ok(!item.update.inUse.names.includes('AccountSwitch-engine.exe'));
    assert.ok(item.update.inUse.paths.length, item.id);
    for (const path of [...item.update.inUse.paths, ...item.update.folders])
      assert.ok(!engine.toLowerCase().includes(path.split('%').at(-1).toLowerCase()), path);
  }
});

test('what to close: programs a person knows, the terminal last, helpers apart', () => {
  const helpers = [['tail.exe'], ['bash.exe', 'bash.exe'], ['timeout.exe'], ['grep.exe']];
  const known = [
    ['gh.exe', 'cmd.exe'],
    ['codex.exe', 'node.exe', 'cmd.exe', 'Paseo.exe'],
    ['codex.exe', 'node.exe', 'cmd.exe', 'WindowsTerminal.exe'],
    ['bash.exe', 'claude.exe', 'Code.exe'],
  ];
  const names = ['Paseo', 'Codex CLI', 'VS Code', '터미널'];
  assert.deepEqual(whatToClose(known), { names, helpers: [] });
  assert.deepEqual(whatToClose([...helpers, ...known]), {
    names,
    helpers: ['tail', 'bash', 'timeout', 'grep'],
  });
  assert.equal(inUseMessage(whatToClose([...helpers, ...known]).names), inUseMessage(names));
  assert.deepEqual(whatToClose(helpers).names, []);
});

test('only helpers in use: the update still stops, and the row asks for no program by name', () =>
  withUpdates({ inUse: () => [['uvx.exe'], ['bash.exe']] }, async ({ service, pc }) => {
    const uv = itemOf(await update(service, 'uv'), 'uv');
    assert.deepEqual([uv.status, uv.reason], ['needs-user', 'IN_USE']);
    assert.match(uv.message, /뒤에서 일하는 프로그램이 아직 쓰고 있어서/);
    assert.doesNotMatch(uv.message, /uvx|bash/);
    assert.match(pc.log(), /쓰는 프로그램 uvx, bash/);
    assert.deepEqual(started(pc), []);
  }));

test('the page: 모두 업데이트 takes only our own rows, and an update’s end stays on its row', () => {
  const map = new Map([
    ['git', news],
    ['gh', { ...news, id: 'gh', ours: false }],
    ['codex', { ...news, id: 'codex' }],
  ]);
  assert.deepEqual(updatable(catalog, map), ['git', 'codex']);
  assert.deepEqual(runRequest(['git'], 'check', [], true), {
    items: ['git'],
    mode: 'check',
    update: true,
  });
  assert.equal('update' in runRequest(['git'], 'check', []), false);
  const last = { id: 'git', status: 'needs-user', reason: 'IN_USE', message: '다음을 끈 뒤' };
  const view = stepFromCheck(catalog, git, installed, { news, lastRun: last, updated: true });
  assert.deepEqual(view.notes, [{ text: '다음을 끈 뒤', tone: 'muted' }]);
  assert.equal(view.node, 'done');
  // An install's old end is still not said of what is installed now.
  assert.deepEqual(stepFromCheck(catalog, git, installed, { lastRun: last }).notes, []);
  const progress = { id: 'git', status: 'running' };
  assert.match(stepFromRun(git, progress, true).meta, /^업데이트 중/);
  assert.match(stepFromRun(git, progress).meta, /^설치 중/);
  const run = { phase: 'finished', items: [] };
  assert.equal(runOutcome({ ...run, update: true }).title, '업데이트 완료');
  assert.equal(runOutcome({ ...run, phase: 'cancelled' }).title, '설치 취소됨');
});
