// SPEC 3.13: newer versions of installed programs, found after a check and shown on their rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { SetupService } from '../src/core/setup/service.ts';
import { isInside, isNewer, plainVersion } from '../src/core/setup/updates.ts';
import {
  checkSummary,
  isSettled,
  newsById,
  parseUpdates,
  stepFromCheck,
} from '../src/ui/setup/setup-logic.ts';
import { APPDATA, BIN, fakePc, LATEST, latestAnswer, PROGRAMS } from './setup-install-helpers.mjs';

const WITH_NEWS = ['git', 'gh', 'node', 'wrangler', 'vercel', 'uv', 'codex'];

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

test('seven programs have news, on Windows only; those that update themselves have none', () => {
  const ids = (items) => items.filter((item) => item.update).map((item) => item.id);
  assert.deepEqual(ids(catalog.items).sort(), [...WITH_NEWS].sort());
  assert.deepEqual(ids(catalogFor('darwin').items), []);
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

// --- The service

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
async function withUpdates({ answers = {}, present = PRESENT, env = {}, versions = {} }, body) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-updates-'));
  const asked = [];
  let clock = new Date('2026-12-14T00:00:00Z').getTime();
  const pc = fakePc({
    present,
    now: () => new Date(clock),
    fetch: async (url) => {
      asked.push(url);
      const answer = answers[url] ?? ANSWERS[url] ?? latestAnswer(url);
      if (answer instanceof Error) throw answer;
      return answer === undefined ? new Response('', { status: 404 }) : new Response(answer);
    },
  });
  Object.assign(pc.env, env);
  Object.assign(pc.versions, { gh: 'gh version 2.50.0 (2026-01-01)', ...versions });
  const service = new SetupService(directory, (task) => task(), pc.check, pc.overrides);
  const wait = (minutes) => (clock += minutes * 60_000);
  try {
    await body({ service, pc, asked, wait, answers });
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
    async ({ service, asked, pc, wait, answers }) => {
      await service.check();
      assert.deepEqual(await service.updates(), []);
      assert.match(pc.log(), /codex: 새 버전을 알아보지 못했어요 \(DOWNLOAD_FAILED\)/);
      assert.match(pc.log(), /uv: 새 버전을 알아보지 못했어요/);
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
  assert.match(other.notes[0].text, /다른 방법으로 설치되어 있어요/);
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
