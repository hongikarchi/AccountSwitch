// SPEC 3.2, 3.3 and 3.13: Design System and 알것 on a pretend Windows PC.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { findLatest } from '../src/core/setup/install-latest.ts';
import { isAllowedDownload } from '../src/core/setup/install-download.ts';
import { initialPicks, installAll } from '../src/ui/setup/setup-logic.ts';
import { stepFromGroup } from '../src/ui/setup/setup-sentences.ts';
import { setupOn } from './helpers/engine/runs.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import {
  exit,
  itemOf,
  LOCAL,
  ok,
  PRETEND_INSTALLER,
  PROGRAMS,
  until,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import { catalog, catalogFor } from './helpers/setup-facts.mjs';

const { test } = engineTests();
const GIT = PROGRAMS + '\\Git\\cmd\\git.exe';

function windowsApp(id, folder, program) {
  const root = LOCAL + '\\' + folder + '\\';
  const exe = root + 'current\\' + program + '.exe';
  const version = root + 'current\\sq.version';
  const api = 'https://api.github.com/repos/hongikarchi/' + id + '/releases/latest';
  const name = folder + '-win-Setup.exe';
  const asset = 'https://github.com/hongikarchi/' + id + '/releases/download/v1.10.0/' + name;
  const setup = name.toLowerCase().slice(0, -4);
  const old = { present: [exe], files: { [version]: '<version>1.9.0</version>' } };
  const digest = 'sha256:' + createHash('sha256').update(PRETEND_INSTALLER).digest('hex');
  const assets = [{ name, browser_download_url: asset, digest }];
  const release =
    (bytes = PRETEND_INSTALLER) =>
    async (url) => {
      if (url === api) return new Response(JSON.stringify({ tag_name: 'v1.10.0', assets }));
      if (url === asset) return new Response(bytes);
      return new Response('', { status: 404 });
    };
  async function press(runner, update = false) {
    await runner.start({ items: [id], mode: 'check', update });
    await until(() => runner.progress().phase !== 'running');
    return itemOf(runner.progress(), id);
  }
  return { id, root, program, exe, version, api, asset, setup, old, release, press };
}

const design = windowsApp('design-system', 'DesignSystem.App', 'DesignSystem');
const reader = windowsApp('knowthings', 'KnowThings.Reader', 'KnowThings');
const {
  id: ID,
  api: API,
  asset: URL,
  version: VERSION,
  setup: SETUP,
  old,
  release,
  press,
} = design;

test('알것 is optional on Windows only and needs no Git', () => {
  const item = catalog.items.find((entry) => entry.id === reader.id);
  assert.equal(item.label, '알것');
  assert.deepEqual(item.dependsOn, []);
  assert.equal(item.mayElevate, false);
  assert.ok(!catalogFor('darwin').items.some((entry) => entry.id === reader.id));
});

test('both apps stay out of the default picks and 전체 설치 until chosen', () => {
  for (const [list, id] of [
    [catalog, ID],
    [catalogFor('darwin'), ID],
    [catalog, reader.id],
  ]) {
    const report = { results: [{ id, status: 'missing' }] };
    const picked = new Set([...initialPicks(list), 'codex']);
    assert.equal(picked.has(id), false);
    assert.equal(installAll(list, report, picked).items.has(id), false);
    picked.add(id);
    assert.equal(installAll(list, report, picked).items.has(id), true);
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
  for (const { id, api, asset } of [design, reader]) {
    for (const url of [api, asset]) {
      assert.equal(isAllowedDownload(url), true);
      assert.equal(isAllowedDownload(url.replace(id, id + '-other')), false);
    }
    assert.equal(isAllowedDownload(api.replace('/latest', '')), false);
  }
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

test('Windows: only a known older sq.version has news, and the app is never started', async () => {
  for (const app of [design, reader])
    await withRunner({ ...app.old, fetch: app.release() }, async ({ pc, directory }) => {
      const service = await setupOn(pc, directory);
      try {
        await service.check();
        assert.deepEqual(await service.updates(), [
          { id: app.id, installed: '1.9.0', latest: '1.10.0', ours: true },
        ]);
        for (const text of ['<version>1.10.0</version>', 'unreadable']) {
          pc.files.write(app.version, text);
          const result = (await service.check()).results.find((entry) => entry.id === app.id);
          assert.equal(result.status, 'installed');
          assert.deepEqual(await service.updates(), []);
        }
        assert.equal(pc.named(app.program.toLowerCase()).length, 0);
        assert.equal(pc.named(app.setup).length, 0);
      } finally {
        await service.close();
      }
    });
});

test('Windows: first install and update both use the verified silent installer', async () => {
  for (const app of [design, reader])
    for (const update of [false, true])
      await withRunner(
        {
          ...(update ? app.old : { present: app === design ? [GIT] : [] }),
          fetch: app.release(),
          on(request, name, pc) {
            if (request.env?.ACCOUNTSWITCH_PATHS) return ok('[]');
            if (name !== app.setup) return;
            pc.add(app.exe);
            pc.files.write(app.version, '<version>1.10.0</version>');
          },
        },
        async ({ runner, pc }) => {
          const result = await app.press(runner, update);
          assert.deepEqual([result.status, result.foundVersion], ['done', '1.10.0']);
          assert.deepEqual(
            pc.named(app.setup).map((call) => call.args),
            [['--silent']],
          );
          assert.equal(pc.named(app.program.toLowerCase()).length, 0);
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

test('Windows: a running app blocks an install even outside its usual folder', async () => {
  for (const app of [design, reader])
    await withRunner(
      { present: [GIT], running: [app.program + '.exe'] },
      async ({ runner, pc }) => {
        assert.equal((await app.press(runner)).reason, 'APP_RUNNING');
        assert.deepEqual(pc.downloads, []);
        assert.equal(pc.named('taskkill').length, 0);
      },
    );
});

test('Windows: when it does not say whether the app runs, nothing is installed over it', async () => {
  for (const app of [design, reader])
    await withRunner(
      { present: [GIT], on: (_request, name) => (name === 'tasklist' ? exit(1) : undefined) },
      async ({ runner, pc }) => {
        const item = await app.press(runner);
        assert.deepEqual([item.status, item.reason], ['needs-user', 'IN_USE_UNKNOWN']);
        assert.deepEqual(pc.downloads, []);
      },
    );
});

test('Windows: an app running before or during the download blocks replacement', async () => {
  for (const app of [design, reader])
    for (const at of [1, 2]) {
      let looks = 0;
      await withRunner(
        {
          ...app.old,
          fetch: app.release(),
          on(request) {
            if (
              request.env?.ACCOUNTSWITCH_PATHS === app.root &&
              request.env.ACCOUNTSWITCH_NAMES === app.program + '.exe'
            )
              return ok(++looks === at ? JSON.stringify([[app.program + '.exe']]) : '[]');
          },
        },
        async ({ runner, pc }) => {
          const item = await app.press(runner, true);
          assert.deepEqual([item.status, item.reason], ['needs-user', 'IN_USE']);
          assert.equal(pc.named(app.setup).length, 0);
          assert.equal(pc.named('taskkill').length, 0);
        },
      );
    }
});
