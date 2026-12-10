// SPEC 3.3 and 3.12, the Slack app (#92, ADR-020): found wherever it is and left alone, installed
// by winget alone on Windows, and from Slack's signed disk image on macOS. Everything is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runChecks } from '../src/core/setup/checks.ts';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { developerIdRequirement, findSigned } from '../src/core/setup/install-signed.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { checkSummary, installAll, stepFromRun } from '../src/ui/setup-logic.ts';
import { exit as pcExit, itemOf, LOCAL, PROGRAMS, withRunner } from './setup-install-helpers.mjs';
import {
  APPS,
  exit,
  fakeMac,
  ok,
  PRETEND_DOWNLOAD,
  runItems,
  withMacRunner,
} from './setup-mac-helpers.mjs';

const ID = 'slack-app';
const windows = catalog.items.find((item) => item.id === ID);
const mac = catalogFor('darwin');
const macItem = mac.items.find((item) => item.id === ID);
const check = (...items) => ({ items, mode: 'check' });

const VERSION = '4.53.304';
const LOOKUP = 'https://slack.com/api/desktop.latestRelease?arch=arm64&variant=dmg';
const IMAGE = `https://downloads.slack-edge.com/desktop-releases/mac/arm64/${VERSION}/Slack-${VERSION}-macOS.dmg`;
const answer = (fields = {}) =>
  JSON.stringify({
    ok: true,
    version: VERSION,
    download_url: IMAGE,
    platform: 'darwin',
    ...fields,
  });
const reader = (text) => async () => Buffer.from(text);

// --- The catalog

test('the Slack app is the first item of the Slack group on both systems and needs nothing', () => {
  for (const [items, item] of [
    [catalog.items, windows],
    [mac.items, macItem],
  ]) {
    const ids = items.map((entry) => entry.id);
    assert.equal(ids.indexOf('slack-plugin'), ids.indexOf(ID) + 1);
    assert.equal(item.label, 'Slack 프로그램');
    assert.equal(item.group, 'slack');
    assert.deepEqual(item.dependsOn, []);
    assert.equal(item.mayElevate, false);
    assert.equal(item.install.automatic, true);
    assert.equal(item.presenceIsNoChoice, true);
  }
  // Claude Code reaches Slack without the desktop app.
  for (const items of [catalog.items, mac.items])
    assert.equal(items.find((entry) => entry.id === 'slack-plugin').dependsOn.includes(ID), false);
});

test('Windows installs it through winget alone: no installer of ours, only a link', () => {
  const [running, winget, manual] = windows.install.steps;
  assert.deepEqual([running.kind, running.image], ['stop-if-running', 'slack.exe']);
  assert.equal(winget.id, 'SlackTechnologies.Slack');
  assert.deepEqual(winget.args.slice(-2), ['--scope', 'user']);
  assert.deepEqual([manual.kind, manual.url], ['manual', 'https://slack.com/downloads/windows']);
  assert.equal(windows.install.steps.length, 3);
  assert.doesNotMatch(JSON.stringify(windows.install), /download-installer|download-latest|sha256/);
});

test('macOS takes Slack’s disk image, held to its signature, into ~/Applications', () => {
  const [running, app] = macItem.install.steps;
  assert.deepEqual([running.kind, running.image], ['stop-if-running', 'Slack']);
  assert.deepEqual(app, {
    kind: 'mac-signed-app',
    release: 'slack-mac',
    app: 'Slack.app',
    folder: '%HOME%/Applications',
  });
});

// --- Where it downloads from

test('only Slack’s release lookup and its Apple silicon images pass the host list', () => {
  for (const url of [LOOKUP, IMAGE]) assert.equal(isAllowedDownload(url), true, url);
  for (const url of [
    'https://slack.com/api/users.list',
    'https://slack.com/downloads/mac',
    'https://downloads.slack-edge.com/desktop-releases/windows/x64/4.53.304/SlackSetup.exe',
    'https://downloads.slack-edge.com/desktop-releases/mac/x64/4.53.304/Slack-4.53.304-macOS.dmg',
    'https://downloads.slack-edge.com.example.com/desktop-releases/mac/arm64/x.dmg',
    'https://a.slack-edge.com/desktop-releases/mac/arm64/x.dmg',
    'http://slack.com/api/desktop.latestRelease',
  ])
    assert.equal(isAllowedDownload(url), false, url);
});

test('the lookup gives the image and a requirement naming Slack’s team and notarization', async () => {
  const found = await findSigned('slack-mac', async (url) => {
    assert.equal(url, LOOKUP);
    return Buffer.from(answer());
  });
  assert.equal(found.url, IMAGE);
  assert.equal(found.version, VERSION);
  assert.equal(found.requirement, developerIdRequirement('BQR82RBBHL'));
  assert.match(found.requirement, /^anchor apple generic and /);
  assert.match(found.requirement, /certificate leaf\[subject\.OU\] = "BQR82RBBHL" and notarized$/);
});

test('an answer of any other shape is LATEST_UNKNOWN, never a guess', async () => {
  for (const text of [
    'not json',
    'null',
    '[]',
    answer({ ok: false }),
    answer({ version: '4.53' }),
    answer({ version: '../../x' }),
    answer({ version: '4.53.305' }),
    answer({ download_url: IMAGE.replace('/arm64/', '/x64/') }),
    answer({ download_url: IMAGE.replace('downloads.slack-edge.com', 'example.com') }),
    answer({ download_url: `${IMAGE}?x=1` }),
    answer({ download_url: undefined }),
  ])
    await assert.rejects(findSigned('slack-mac', reader(text)), { reason: 'LATEST_UNKNOWN' }, text);
});

// --- Windows

const WINDOWS_PLACES = [
  `${LOCAL}\\slack\\slack.exe`,
  `${PROGRAMS}\\Slack\\slack.exe`,
  `${LOCAL}\\Packages\\com.tinyspeck.slackdesktop_8yrtsj140pw4g`,
];

test('Windows: a Slack from any installer counts, and nothing runs for it', async () => {
  for (const place of WINDOWS_PLACES)
    await withRunner({ present: [place] }, async ({ runner, pc }) => {
      runner.start(check(ID));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), ID).status, 'done', place);
      assert.equal(pc.named('winget').length, 0);
      assert.equal(pc.named('tasklist').length, 0);
    });
});

test('Windows: winget installs it for this user, and Slack is never started', () =>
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
      assert.deepEqual(winget.args.slice(0, 3), ['install', '--id', 'SlackTechnologies.Slack']);
      assert.deepEqual(winget.args.slice(-2), ['--scope', 'user']);
      assert.deepEqual(pc.downloads, []);
      assert.equal(pc.named('slack').length, 0);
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
        assert.match(item.message, /공식 내려받기 페이지/);
        assert.deepEqual(pc.downloads, []);
        // The row shows the link.
        assert.equal(stepFromRun(windows, item).manual.url, 'https://slack.com/downloads/windows');
      },
    );
});

test('Windows: a winget code on the stop list ends the item as that code says', () =>
  withRunner(
    { on: (_request, name) => (name === 'winget' ? pcExit(0x8a15010f) : undefined) },
    async ({ runner }) => {
      runner.start(check(ID));
      await runner.settled();
      const item = itemOf(runner.progress(), ID);
      assert.deepEqual([item.status, item.reason], ['needs-user', 'WINGET_BLOCKED_BY_POLICY']);
      // Not the download link: winget was not what failed.
      assert.equal(stepFromRun(windows, item).manual, undefined);
    },
  ));

test('Windows: a Slack that is running somewhere the check does not look is left alone', () =>
  withRunner({ running: ['slack.exe'] }, async ({ runner, pc }) => {
    runner.start(check(ID));
    await runner.settled();
    const item = itemOf(runner.progress(), ID);
    assert.deepEqual([item.status, item.reason], ['needs-user', 'APP_RUNNING']);
    assert.match(item.message, /Slack을 완전히 끈 뒤/);
    assert.equal(pc.named('winget').length, 0);
    assert.equal(pc.named('taskkill').length, 0);
    assert.equal(stepFromRun(windows, item).manual, undefined);
  }));

// --- macOS

/** hdiutil "attaches" an image holding Slack.app; ditto "copies" it. */
const slackImage = (request, name, pc) => {
  if (name === 'hdiutil' && request.args[0] === 'attach') {
    pc.add(`${request.args.at(-1)}/Slack.app/Contents/MacOS/Slack`);
    return ok();
  }
  if (name === 'ditto') {
    pc.add(`${request.args[1]}/Contents/MacOS/Slack`);
    return ok();
  }
  return undefined;
};
const slackFetch = (lookup = answer()) => {
  const downloads = [];
  const fetch = async (url) => {
    downloads.push(url);
    return new Response(url === LOOKUP ? lookup : PRETEND_DOWNLOAD);
  };
  return { fetch, downloads };
};

test('macOS: a Slack in either applications folder counts as installed', async () => {
  for (const folder of ['/Applications', APPS]) {
    const pc = fakeMac({ present: [`${folder}/Slack.app/Contents/MacOS/Slack`] });
    const report = await runChecks(pc.check, [macItem]);
    assert.equal(report.results[0].status, 'installed', folder);
    assert.deepEqual(pc.calls, []);
  }
  const none = await runChecks(fakeMac().check, [macItem]);
  assert.equal(none.results[0].status, 'missing');
});

test('macOS: the image is checked by its signature before it is attached, then copied', () => {
  const { fetch, downloads } = slackFetch();
  return withMacRunner({ on: slackImage, fetch }, async ({ runner, mac: pc }) => {
    const run = await runItems(runner, [ID]);
    assert.equal(itemOf(run, ID).status, 'done');
    assert.deepEqual(downloads, [LOOKUP, IMAGE]);
    const [codesign] = pc.named('codesign');
    assert.equal(codesign.program, '/usr/bin/codesign');
    assert.deepEqual(codesign.args.slice(0, 3), [
      '--verify',
      '--strict',
      `-R=${developerIdRequirement('BQR82RBBHL')}`,
    ]);
    const [attach, detach] = pc.named('hdiutil');
    assert.equal(codesign.args[3], attach.args[1]);
    assert.match(attach.args[1], /Slack-4\.53\.304-macOS\.dmg$/);
    assert.ok(pc.calls.indexOf(codesign) < pc.calls.indexOf(attach));
    assert.ok(attach.args.includes('-readonly'));
    assert.deepEqual(detach.args, ['detach', attach.args.at(-1)]);
    const [ditto] = pc.named('ditto');
    assert.match(ditto.args[1], /^\/Users\/tester\/Applications\/Slack\.app\.installing-/);
    assert.equal(pc.has(`${APPS}/Slack.app/Contents/MacOS/Slack`), true);
    assert.equal(pc.has(attach.args[1]), false);
    // Slack is never started or stopped, and nothing asks for a password.
    assert.equal(
      pc.calls.some((call) => /open|sudo|osascript|kill/.test(call.program)),
      false,
    );
  });
});

test('macOS: an image that is not signed as Slack signs is never attached', async () => {
  const notStarted = { code: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' };
  for (const refused of [exit(1), exit(3), notStarted]) {
    const { fetch } = slackFetch();
    await withMacRunner(
      {
        fetch,
        on: (request, name, pc) => (name === 'codesign' ? refused : slackImage(request, name, pc)),
      },
      async ({ runner, mac: pc }) => {
        const run = await runItems(runner, [ID]);
        const item = itemOf(run, ID);
        assert.deepEqual([item.status, item.reason], ['failed', 'SIGNATURE_MISMATCH']);
        assert.equal(pc.named('hdiutil').length, 0);
        assert.equal(pc.named('ditto').length, 0);
        assert.equal(pc.has(`${APPS}/Slack.app`), false);
        // The refused download does not stay on disk.
        assert.equal(pc.has(pc.named('codesign')[0].args[3]), false);
      },
    );
  }
});

test('macOS: an address of another shape is never downloaded', () => {
  const { fetch, downloads } = slackFetch(
    answer({ download_url: IMAGE.replace('downloads.slack-edge.com', 'example.com') }),
  );
  return withMacRunner({ on: slackImage, fetch }, async ({ runner, mac: pc }) => {
    const run = await runItems(runner, [ID]);
    assert.equal(itemOf(run, ID).reason, 'LATEST_UNKNOWN');
    assert.deepEqual(downloads, [LOOKUP]);
    assert.equal(pc.named('codesign').length, 0);
  });
});

test('macOS: a running Slack with no app in either folder is left alone', () => {
  const { fetch, downloads } = slackFetch();
  return withMacRunner(
    { on: slackImage, fetch, running: ['Slack'] },
    async ({ runner, mac: pc }) => {
      const run = await runItems(runner, [ID]);
      const item = itemOf(run, ID);
      assert.deepEqual([item.status, item.reason], ['needs-user', 'APP_RUNNING']);
      assert.deepEqual(downloads, []);
      assert.equal(pc.named('pgrep')[0].args.at(-1), 'Slack');
      assert.equal(pc.named('hdiutil').length, 0);
    },
  );
});

test('macOS: when pgrep cannot say, the install goes on, since the check found no Slack', () => {
  const { fetch } = slackFetch();
  return withMacRunner(
    {
      fetch,
      on: (request, name, pc) => (name === 'pgrep' ? exit(3) : slackImage(request, name, pc)),
    },
    async ({ runner }) => {
      const run = await runItems(runner, [ID]);
      assert.equal(itemOf(run, ID).status, 'done');
    },
  );
});

// --- The page: 전체 설치 and the count (SPEC 3.2, 3.3)

const none = new Set();
function report(of, overrides = {}) {
  return {
    platform: 'win32',
    supported: true,
    startedAt: '2026-12-10T00:00:00.000Z',
    finishedAt: '2026-12-10T00:00:01.000Z',
    pathSource: 'registry',
    results: of.items.map((entry) => ({
      id: entry.id,
      pinnedVersion: entry.pinnedVersion,
      status: 'installed',
      ...overrides[entry.id],
    })),
  };
}
const missing = { status: 'missing' };

test('a Slack app that is there does not bring the Claude Code plugin along', () => {
  for (const of of [catalog, mac]) {
    const total = (state) => Number(checkSummary(of, state, none).match(/\d+/)[0]);
    const everything = total(report(of));
    // Slack is there, the plugin is not, and the Slack card was never ticked.
    const state = report(of, { 'slack-plugin': missing });
    assert.equal(installAll(of, state, none).items.has('slack-plugin'), false);
    assert.equal(total(state), everything - 2);
    // Ticked: both count, and the plugin installs.
    const ticked = new Set(['slack']);
    assert.deepEqual([...installAll(of, state, ticked).items], ['slack-plugin']);
    assert.equal(Number(checkSummary(of, state, ticked).match(/\d+/)[0]), everything);
  }
});

test('with the plugin there, or the Slack card ticked, a missing Slack app installs and counts', () => {
  for (const of of [catalog, mac]) {
    const state = report(of, { [ID]: missing });
    assert.deepEqual([...installAll(of, state, none).items], [ID]);
    const [total, done] = checkSummary(of, state, none).match(/\d+/g).map(Number);
    assert.equal(total - done, 1);
    const neither = report(of, { [ID]: missing, 'slack-plugin': missing });
    assert.deepEqual([...installAll(of, neither, none).items], []);
    assert.deepEqual([...installAll(of, neither, new Set(['slack'])).items], [ID, 'slack-plugin']);
  }
});
