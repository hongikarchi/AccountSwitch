// SPEC 3.2, 3.3 and 3.13: Design System on a pretend Windows PC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { findLatest } from '../src/core/setup/install-latest.ts';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { SetupService } from '../src/core/setup/service.ts';
import { initialPicks, installAll, stepFromGroup } from '../src/ui/setup/setup-logic.ts';
import {
  itemOf,
  LOCAL,
  ok,
  PRETEND_INSTALLER,
  PROGRAMS,
  until,
  withRunner,
} from './setup-install-helpers.mjs';

const ID = 'design-system';
const GIT = PROGRAMS + '\\Git\\cmd\\git.exe';
const CURRENT = LOCAL + '\\DesignSystem.App\\current\\';
const EXE = CURRENT + 'DesignSystem.exe';
const VERSION = CURRENT + 'sq.version';
const API = 'https://api.github.com/repos/hongikarchi/design-system/releases/latest';
const NAME = 'DesignSystem.App-win-Setup.exe';
const URL = 'https://github.com/hongikarchi/design-system/releases/download/v1.10.0/' + NAME;
const SETUP = NAME.toLowerCase().slice(0, -4);
const old = { present: [EXE], files: { [VERSION]: '<version>1.9.0</version>' } };

function release(bytes = PRETEND_INSTALLER) {
  const digest = 'sha256:' + createHash('sha256').update(PRETEND_INSTALLER).digest('hex');
  const assets = [{ name: NAME, browser_download_url: URL, digest }];
  return async (url) => {
    if (url === API) return new Response(JSON.stringify({ tag_name: 'v1.10.0', assets }));
    if (url === URL) return new Response(bytes);
    return new Response('', { status: 404 });
  };
}

async function press(runner, update = false) {
  runner.start({ items: [ID], mode: 'check', update });
  await until(() => runner.progress().phase !== 'running');
  return itemOf(runner.progress(), ID);
}

test('Design System stays out of the default picks and 전체 설치 until chosen', () => {
  for (const list of [catalog, catalogFor('darwin')]) {
    const report = { results: [{ id: ID, status: 'missing' }] };
    const picked = new Set([...initialPicks(list), 'codex']);
    assert.equal(picked.has(ID), false);
    assert.equal(installAll(list, report, picked).items.has(ID), false);
    picked.add(ID);
    assert.equal(installAll(list, report, picked).items.has(ID), true);
  }
});

test('new versions unfold the optional group to show the update button', () => {
  const group = catalog.groups.find((group) => group.id === ID);
  const report = { results: [{ id: ID, status: 'installed' }] };
  const news = new Map([[ID, { id: ID, installed: '1.9.0', latest: '1.10.0', ours: true }]]);
  assert.equal(
    stepFromGroup(catalog, group, report, new Map(), 'check', new Set(), news).attention,
    true,
  );
});

test('only the intended release lookup and repository pass the host list', () => {
  for (const url of [API, URL]) {
    assert.equal(isAllowedDownload(url), true);
    assert.equal(isAllowedDownload(url.replace('design-system', 'design-system-other')), false);
  }
  assert.equal(isAllowedDownload(API.replace('/latest', '')), false);
});

test('a fixed asset needs a stable tag, a matching release URL and the published hash', async () => {
  const source = catalog.items.find((item) => item.id === ID).update.newest.installer;
  for (const change of [
    (answer) => {
      answer.tag_name = 'v1.10.0-beta';
    },
    (answer) => {
      answer.assets[0].browser_download_url = URL.replace('v1.10.0', 'v1.9.0');
    },
    (answer) => {
      delete answer.assets[0].digest;
    },
  ]) {
    const answer = await (await release()(API)).json();
    change(answer);
    await assert.rejects(
      findLatest(source, async () => Buffer.from(JSON.stringify(answer))),
      { reason: 'LATEST_UNKNOWN' },
    );
  }
});

test('Windows: only a known older sq.version has news, and the app is never started', () =>
  withRunner({ ...old, fetch: release() }, async ({ pc, directory }) => {
    const service = new SetupService(directory, pc.check.exclusive, pc.check, pc.overrides);
    try {
      await service.check();
      assert.deepEqual(await service.updates(), [
        { id: ID, installed: '1.9.0', latest: '1.10.0', ours: true },
      ]);
      for (const text of ['<version>1.10.0</version>', 'unreadable']) {
        pc.files.write(VERSION, text);
        const result = (await service.check()).results.find((entry) => entry.id === ID);
        assert.equal(result.status, 'installed');
        assert.deepEqual(await service.updates(), []);
      }
      assert.equal(pc.named('designsystem').length, 0);
      assert.equal(pc.named(SETUP).length, 0);
    } finally {
      await service.close();
    }
  }));

test('Windows: first install and update both use the verified silent installer', async () => {
  for (const update of [false, true])
    await withRunner(
      {
        ...(update ? old : { present: [GIT] }),
        fetch: release(),
        on(request, name, pc) {
          if (request.env?.ACCOUNTSWITCH_PATHS) return ok('[]');
          if (name !== SETUP) return;
          pc.add(EXE);
          pc.files.write(VERSION, '<version>1.10.0</version>');
        },
      },
      async ({ runner, pc }) => {
        const result = await press(runner, update);
        assert.deepEqual([result.status, result.foundVersion], ['done', '1.10.0']);
        assert.deepEqual(
          pc.named(SETUP).map((call) => call.args),
          [['--silent']],
        );
        assert.equal(pc.named('designsystem').length, 0);
      },
    );
});

test('Windows: the app has updated itself while the download was in progress', () => {
  let looks = 0;
  return withRunner(
    {
      ...old,
      fetch: release(),
      on(request, name, pc) {
        if (request.env?.ACCOUNTSWITCH_PATHS) {
          if (++looks === 2) pc.files.write(VERSION, '<version>1.11.0</version>');
          return ok('[]');
        }
      },
    },
    async ({ runner, pc }) => {
      assert.equal((await press(runner, true)).reason, 'APP_CHANGED');
      assert.equal(pc.named(SETUP).length, 0);
    },
  );
});

test('Windows: a changed download never runs', () =>
  withRunner({ present: [GIT], fetch: release('changed') }, async ({ runner, pc }) => {
    assert.equal((await press(runner)).reason, 'HASH_MISMATCH');
    assert.equal(pc.named(SETUP).length, 0);
  }));

test('Windows: a running app blocks an install even outside its usual folder', () =>
  withRunner({ present: [GIT], running: ['DesignSystem.exe'] }, async ({ runner, pc }) => {
    assert.equal((await press(runner)).reason, 'APP_RUNNING');
    assert.deepEqual(pc.downloads, []);
    assert.equal(pc.named('taskkill').length, 0);
  }));

test('Windows: an app running before or during the download blocks replacement', async () => {
  for (const at of [1, 2]) {
    let looks = 0;
    await withRunner(
      {
        ...old,
        fetch: release(),
        on(request) {
          if (request.env?.ACCOUNTSWITCH_PATHS)
            return ok(++looks === at ? '[["DesignSystem.exe"]]' : '[]');
        },
      },
      async ({ runner, pc }) => {
        const item = await press(runner, true);
        assert.deepEqual([item.status, item.reason], ['needs-user', 'IN_USE']);
        assert.equal(pc.named(SETUP).length, 0);
        assert.equal(pc.named('taskkill').length, 0);
      },
    );
  }
});
