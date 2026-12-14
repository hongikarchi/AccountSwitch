// SPEC 3.3 and 3.12, ego lite (#200, ADR-031): the default browser of the global rules. Found
// wherever its installer puts it and left alone; installed by winget alone on Windows, a link only
// on macOS. Everything is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runChecks } from '../src/core/setup/checks.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { stepFromRun } from '../src/ui/setup/setup-logic.ts';
import { exit as pcExit, itemOf, LOCAL, PROGRAMS, withRunner } from './setup-install-helpers.mjs';
import { APPS, fakeMac } from './setup-mac-helpers.mjs';

const ID = 'ego-lite';
const LINK = 'https://github.com/citrolabs/ego-lite';
const windows = catalog.items.find((item) => item.id === ID);
const mac = catalogFor('darwin');
const macItem = mac.items.find((item) => item.id === ID);
const check = (...items) => ({ items, mode: 'check' });
const WINDOWS_PLACES = [
  `${PROGRAMS}\\Citro Labs\\ego lite\\Application\\ego.exe`,
  `${LOCAL}\\Citro Labs\\ego lite\\Application\\ego.exe`,
];

// --- The catalog

test('ego lite is the one item of its own card, which starts ticked like Paseo’s', () => {
  for (const of of [catalog, mac]) {
    assert.deepEqual(
      of.items.filter((entry) => entry.group === 'ego').map((entry) => entry.id),
      [ID],
    );
    const group = of.groups.find((entry) => entry.id === 'ego');
    assert.equal(group.label, 'ego lite');
    assert.equal(group.optional, true);
    assert.equal(group.defaultPicked, true);
    assert.match(group.description, /관리자 확인 창/);
    // Right after Paseo in the card order.
    const ids = of.groups.map((entry) => entry.id);
    assert.equal(ids.indexOf('ego'), ids.indexOf('paseo') + 1);
  }
  assert.deepEqual(windows.dependsOn, []);
  assert.equal(windows.pinnedVersion, 'latest');
  assert.equal(windows.mayElevate, true);
  // ego's first run puts ego-browser on the user PATH, which a running Paseo does not see.
  assert.equal(windows.install.noteIfRunning.image, 'Paseo.exe');
  assert.equal(macItem.mayElevate, false);
});

test('Windows installs it through winget alone: no installer of ours, only a link', () => {
  const [running, winget, manual] = windows.install.steps;
  assert.deepEqual([running.kind, running.image], ['stop-if-running', 'ego.exe']);
  assert.equal(winget.kind, 'winget');
  assert.equal(winget.id, 'CitroLabs.EgoLite');
  assert.doesNotMatch(winget.args.join(' '), /--scope|--version/);
  assert.deepEqual([manual.kind, manual.url], ['manual', LINK]);
  assert.equal(windows.install.steps.length, 3);
  assert.doesNotMatch(JSON.stringify(windows.install), /download-installer|download-latest|sha256/);
});

test('macOS: a check and a link, nothing downloaded or run', () => {
  assert.equal(macItem.install.automatic, false);
  assert.deepEqual(
    macItem.install.steps.map((step) => [step.kind, step.url]),
    [['manual', LINK]],
  );
  assert.match(macItem.check.path, /\/ego lite\.app$/);
});

// --- Windows

test('Windows: an ego in either place counts, and nothing runs for it', async () => {
  for (const place of WINDOWS_PLACES)
    await withRunner({ present: [place] }, async ({ runner, pc }) => {
      runner.start(check(ID));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), ID).status, 'done', place);
      assert.equal(pc.named('winget').length, 0);
      assert.equal(pc.named('tasklist').length, 0);
    });
});

test('Windows: winget installs it, nothing is downloaded by us, and ego is never started', () =>
  withRunner(
    {
      on: (_request, name, pc) => {
        if (name === 'winget') pc.add(WINDOWS_PLACES[0]);
      },
    },
    async ({ runner, pc }) => {
      runner.start(check(ID));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), ID).status, 'done');
      const [winget] = pc.named('winget');
      assert.deepEqual(winget.args.slice(0, 3), ['install', '--id', 'CitroLabs.EgoLite']);
      assert.deepEqual(pc.downloads, []);
      assert.equal(pc.named('ego').length, 0);
      assert.equal(pc.named('taskkill').length, 0);
    },
  ));

test('Windows: when winget cannot install it, the user gets the link and nothing is downloaded', async () => {
  const missingWinget = () => ({
    code: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    spawnError: 'ENOENT',
  });
  for (const answerOf of [missingWinget, () => pcExit(1)])
    await withRunner(
      { on: (_request, name) => (name === 'winget' ? answerOf() : undefined) },
      async ({ runner, pc }) => {
        runner.start(check(ID));
        await runner.settled();
        const item = itemOf(runner.progress(), ID);
        assert.deepEqual([item.status, item.reason], ['needs-user', 'MANUAL']);
        assert.match(item.message, /공식 페이지의 내려받기 버튼/);
        assert.deepEqual(pc.downloads, []);
        assert.equal(stepFromRun(windows, item).manual.url, LINK);
      },
    );
});

test('Windows: an ego that is running somewhere the check does not look is left alone', () =>
  withRunner({ running: ['ego.exe'] }, async ({ runner, pc }) => {
    runner.start(check(ID));
    await runner.settled();
    const item = itemOf(runner.progress(), ID);
    assert.deepEqual([item.status, item.reason], ['needs-user', 'APP_RUNNING']);
    assert.match(item.message, /ego lite를 완전히 끈 뒤/);
    assert.equal(pc.named('winget').length, 0);
    assert.equal(pc.named('taskkill').length, 0);
  }));

// --- macOS

test('macOS: an ego lite.app in either applications folder counts as installed', async () => {
  for (const folder of ['/Applications', APPS]) {
    const pc = fakeMac({ present: [`${folder}/ego lite.app/Contents/MacOS/ego lite`] });
    const report = await runChecks(pc.check, [macItem]);
    assert.equal(report.results[0].status, 'installed', folder);
    assert.deepEqual(pc.calls, []);
  }
  const none = await runChecks(fakeMac().check, [macItem]);
  assert.equal(none.results[0].status, 'missing');
});
