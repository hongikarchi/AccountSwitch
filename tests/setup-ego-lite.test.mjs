// SPEC 3.3 and 3.12, ego lite (#200, ADR-031): the default browser of the global rules. Found
// wherever its installer puts it and left alone; installed by winget alone on Windows, and from its
// signed disk image on macOS (#263). Everything is a fake.
import assert from 'node:assert/strict';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { findSigned } from '../src/core/setup/install-signed.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { stepFromRun } from '../src/ui/setup/setup-sentences.ts';
import {
  exit as pcExit,
  itemOf,
  LOCAL,
  PROGRAMS,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import {
  APPS,
  exit,
  fakeMac,
  ok,
  PRETEND_DOWNLOAD,
  runItems,
  withMacRunner,
} from './helpers/setup-mac-helpers.mjs';
import { runChecks } from './helpers/engine/checks.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();

const ID = 'ego-lite';
const LINK = 'https://github.com/citrolabs/ego-lite';
const IMAGE = 'https://cdn.ego.app/setup/macos/arm64/egolite.dmg';
const REQUIREMENT =
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ' and certificate leaf[subject.OU] = "JGQLC6YQYJ" and notarized';
const FIRST_RUN = '이제 ego lite를 한 번 열어 첫 설정을 끝까지 진행하세요.';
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

test('macOS takes ego’s disk image, held to its signature and bundle id, into ~/Applications', () => {
  assert.equal(macItem.install.automatic, true);
  const [running, app] = macItem.install.steps;
  assert.deepEqual([running.kind, running.image], ['stop-if-running', 'ego lite']);
  assert.deepEqual(app, {
    kind: 'mac-signed-app',
    release: 'ego-mac',
    app: 'ego lite.app',
    folder: '%HOME%/Applications',
    bundleId: 'com.citrolabs.ego.lite',
    note: FIRST_RUN,
  });
  assert.match(macItem.description, /한 번 열어 첫 설정을/);
});

test('only ego’s one address passes the host list, and it needs no lookup', () => {
  assert.equal(isAllowedDownload(IMAGE), true);
  for (const url of [
    'https://cdn.ego.app/setup/macos/x64/egolite.dmg',
    'https://cdn.ego.app/setup/windows/x64/egoliteSetup.exe',
    'https://cdn.ego.app.example.com/setup/macos/arm64/egolite.dmg',
    'http://cdn.ego.app/setup/macos/arm64/egolite.dmg',
  ])
    assert.equal(isAllowedDownload(url), false, url);
  const found = findSigned('ego-mac');
  assert.deepEqual(found, { url: IMAGE, requirement: REQUIREMENT });
});

// --- Windows

test('Windows: an ego in either place counts, and nothing runs for it', async () => {
  for (const place of WINDOWS_PLACES)
    await withRunner({ present: [place] }, async ({ runner, pc }) => {
      await runner.start(check(ID));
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
      await runner.start(check(ID));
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
        await runner.start(check(ID));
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
    await runner.start(check(ID));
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

/** hdiutil "attaches" an image holding ego lite.app; ditto "copies" it. */
const egoImage = (request, name, pc) => {
  if (name === 'hdiutil' && request.args[0] === 'attach') {
    pc.add(`${request.args.at(-1)}/ego lite.app/Contents/MacOS/ego lite`);
    return ok();
  }
  if (name === 'ditto') {
    pc.add(`${request.args[1]}/Contents/MacOS/ego lite`);
    return ok();
  }
  return undefined;
};
const egoFetch = () => {
  const downloads = [];
  const fetch = async (url) => (downloads.push(url), new Response(PRETEND_DOWNLOAD));
  return { fetch, downloads };
};

test('macOS: the image and its app are checked, the app copied, and the row says to open it once', () => {
  const { fetch, downloads } = egoFetch();
  return withMacRunner({ on: egoImage, fetch }, async ({ runner, mac: pc }) => {
    const item = itemOf(await runItems(runner, [ID]), ID);
    assert.equal(item.status, 'done');
    assert.equal(item.message, FIRST_RUN);
    assert.deepEqual(downloads, [IMAGE]);
    const [attach, detach] = pc.named('hdiutil');
    const mount = attach.args.at(-1);
    const [image, app] = pc.named('codesign');
    assert.deepEqual(image.args, ['--verify', '--strict', `-R=${REQUIREMENT}`, attach.args[1]]);
    assert.deepEqual(app.args, [
      '--verify',
      `-R=${REQUIREMENT} and identifier "com.citrolabs.ego.lite"`,
      `${mount}/ego lite.app`,
    ]);
    const [ditto] = pc.named('ditto');
    const order = [image, attach, app, ditto, detach].map((call) => pc.calls.indexOf(call));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
    assert.equal(pc.has(`${APPS}/ego lite.app/Contents/MacOS/ego lite`), true);
    assert.equal(pc.has(attach.args[1]), false);
    // ego is never started or stopped, and nothing asks for a password.
    assert.equal(
      pc.calls.some((call) => /open|sudo|osascript|kill/.test(call.program)),
      false,
    );
  });
});

test('macOS: an image of another signer is never attached, and another app in it never copied', async () => {
  for (const refused of ['image', 'app']) {
    const { fetch } = egoFetch();
    await withMacRunner(
      {
        fetch,
        on: (request, name, pc) =>
          name === 'codesign' && request.args.includes('--strict') === (refused === 'image')
            ? exit(3)
            : egoImage(request, name, pc),
      },
      async ({ runner, mac: pc }) => {
        const item = itemOf(await runItems(runner, [ID]), ID);
        assert.deepEqual([item.status, item.reason], ['failed', 'SIGNATURE_MISMATCH']);
        // Attached only for the app's check, and then detached.
        assert.deepEqual(
          pc.named('hdiutil').map((call) => call.args[0]),
          refused === 'image' ? [] : ['attach', 'detach'],
        );
        assert.equal(pc.named('ditto').length, 0);
        assert.equal(pc.has(`${APPS}/ego lite.app`), false);
      },
    );
  }
});

test('macOS: a running ego lite with no app in either folder is left alone', () => {
  const { fetch, downloads } = egoFetch();
  return withMacRunner(
    { on: egoImage, fetch, running: ['ego lite'] },
    async ({ runner, mac: pc }) => {
      const item = itemOf(await runItems(runner, [ID]), ID);
      assert.deepEqual([item.status, item.reason], ['needs-user', 'APP_RUNNING']);
      assert.deepEqual(downloads, []);
      assert.equal(pc.named('hdiutil').length, 0);
    },
  );
});
