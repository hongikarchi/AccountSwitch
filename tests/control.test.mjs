import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { catalog, PINS } from '../src/core/setup/manifest.ts';
import { controlInstalled, installControl } from '../src/core/setup/window-control.ts';
import { expandPath } from '../src/core/system/environment.ts';
import { actionFor, installAll, installPlan, missingItems } from '../src/ui/setup/setup-logic.ts';
import { confirmationsFor, stepFromGroup } from '../src/ui/setup/setup-sentences.ts';
import { runChecks } from './helpers/engine/checks.mjs';
import { runnerOn } from './helpers/engine/runs.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';
import {
  APPDATA,
  exit,
  HOME,
  itemOf,
  LOCAL,
  memoryFiles,
  ok,
  PROGRAMS,
  until,
} from './helpers/setup-install-helpers.mjs';

const { test } = engineTests(import.meta);

const controls = catalog.items.filter((item) => item.check.kind === 'window-control');
const rowOf = (host) => controls.find((item) => item.check.host === host);

const CONTROL = LOCAL + '\\AccountSwitch\\control';
const SENDER = CONTROL + '\\control.exe';
const RECEIPT = CONTROL + '\\rhino.json';
const CAD_RECEIPT = CONTROL + '\\zwcad.json';
const CAD_LIBRARY = CONTROL + '\\AccountSwitch.Zwcad.dll';
const YAK = APPDATA + '\\McNeel\\Rhinoceros\\packages\\8.0\\accountswitch-control';
const POINTER = YAK + '\\manifest.txt';
const packageOf = (version) => [
  `${YAK}\\${version}\\net8.0\\Control.rhp`,
  `${YAK}\\${version}\\manifest.yml`,
];
const [PLUGIN, METADATA] = packageOf(PINS.control.rhino);
const [OLD_PLUGIN, OLD_METADATA] = packageOf('1.0.0');

test('only the three explicit control rows can install or remove the listeners', () => {
  assert.equal(controls.length, 3);
  const report = { results: catalog.items.map(({ id }) => ({ id, status: 'missing' })) };
  const picked = new Set(['claude', 'rhino', 'blender', 'zwcad']);
  for (const item of controls) {
    assert.equal(item.pinnedVersion, PINS.control[item.check.host]);
    assert.equal(actionFor(item, { status: 'missing' }).kind, 'install');
    assert.deepEqual(installPlan(catalog, report, [item.id]), {
      items: [item.id],
      extra: [],
      blockedBy: [item.check.host],
    });
    assert.equal(installAll(catalog, report, picked).items.has(item.id), false);
    assert.equal(missingItems(catalog, report, picked).has(item.id), false);
    const group = catalog.groups.find((x) => x.id === item.group);
    assert.equal(
      stepFromGroup(catalog, group, report, new Map(), 'check', picked).install.includes(item.id),
      false,
    );
    const installed = { results: [{ id: item.id, status: 'installed' }] };
    assert.deepEqual(installPlan(catalog, installed, [item.id]).blockedBy, []);
    assert.equal(confirmationsFor(catalog, installed, [item.id])[0].replace, true);
  }
});

/** The step on a pretend PC, by the engine under test. `t` is the test, which closes it. */
function pc(t) {
  const files = memoryFiles();
  const entry = {
    location: 'C:\\cad',
    version: '2023',
    language: 'ko-KR',
    backup: '1',
    control: '',
  };
  const snapshot = {
    zwcadInstalls: [entry],
    zwcadCom: 'C:\\cad\\ZWCAD.exe',
    blenderInstalls: [{ name: 'Blender', version: '5.2.0', location: '' }],
    machinePath: null,
    userPath: null,
    pythonUtf8: null,
    documents: null,
    executionPolicy: {},
  };
  /** What answers with an error: `snapshot`, `compiler` or `registry`. */
  const broken = new Set();
  const exec = async ({ program, args, env }) => {
    if (broken.has(program.endsWith('csc.exe') ? 'compiler' : 'registry')) return exit(1);
    if (program.endsWith('csc.exe')) {
      assert.ok(args.includes('/r:C:\\cad\\ZwManaged.dll'));
      files.write(args.find((x) => x.startsWith('/out:')).slice(5), 'fixture');
    } else {
      assert.match(
        env.AS_CONTROL_KEY,
        /^Software\\ZWSOFT\\ZWCAD\\2023\\ko-KR\\Applications\\AccountSwitchControl$/,
      );
      entry.control = args.at(-1).includes('DeleteSubKey') ? '' : env.AS_CONTROL_DLL;
    }
    return ok();
  };
  const fake = { files, broken, entry, snapshot, exec };
  return { files, broken, ...(engine === 'rust' ? rustSteps(t, fake) : nodeSteps(fake)) };
}

const programs = new Set([PROGRAMS + '\\Rhino 8\\System\\Rhino.exe', 'C:\\cad\\ZWCAD.exe']);

/** What a check sees. `before` answers instead of the PC, for as long as it gives something. */
function checkOn({ files, broken, snapshot, exec }, before = () => undefined) {
  return realCheckDeps({
    platform: 'win32',
    env: { ProgramFiles: PROGRAMS },
    home: HOME,
    run: async (request) => {
      if (!request.args.at(-1).includes('GetFolderPath')) return exec(request);
      const early = before();
      if (!early && broken.has('snapshot')) return exit(1);
      return ok(JSON.stringify(early?.snapshot ?? snapshot));
    },
    exists: (file) => programs.has(file) || files.store.has(file),
    listFolders: () => [],
    listFiles: () => [],
    readFile: (file) => {
      const early = before();
      return early ? early.readFile(file) : files.read(file);
    },
    executable: () => undefined,
    exclusive: (task) => task(),
  });
}

function nodeSteps(fake) {
  const { files, snapshot, exec } = fake;
  const check = checkOn(fake);
  const path = (name) => expandPath(name, {}, HOME);
  const ctx = { deps: { files, check }, path, childEnv: () => ({}), exec };
  return {
    apply: (item, replace = false) =>
      installControl({ ...ctx, item, replace }, (name) => Buffer.from(name)),
    installed: async (item) => controlInstalled(item.check.host, check, path, snapshot),
  };
}

/**
 * The Rust engine does the step only in a run, which looks at the row first and begins only when it
 * is as its button needs it. So until the step reads its first file, the row looks like that.
 */
function rustSteps(t, fake) {
  const { files, entry, snapshot } = fake;
  const directory = mkdtempSync(join(tmpdir(), 'accountswitch-control-'));
  let early;
  let log = '';
  const own = Object.assign(Object.create(files), {
    read(file) {
      early = undefined;
      return files.read(file);
    },
    append: (_file, text) => (log += text),
  });
  const check = checkOn(fake, () => early);
  let runner;
  t.after(async (t) => {
    await (await runner)?.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return {
    async apply(item, replace = false) {
      runner ??= runnerOn({ check, overrides: { files: own } }, directory);
      const run = await runner;
      early = replace ? looksInstalled(item, entry, snapshot) : { readFile: () => undefined };
      log = '';
      await run.start({ mode: 'auto', items: [item.id], replace: replace ? [item.id] : [] });
      await until(() => run.progress().phase !== 'running', 'the end of the step');
      assert.equal(early, undefined, 'the step did not begin: ' + JSON.stringify(run.progress()));
      const { status, reason, message } = itemOf(run.progress(), item.id);
      if (status === 'done') return;
      await run.skip(item.id);
      await run.settled();
      const unexpected = /뜻밖의 오류: (.*)/.exec(log)?.[1];
      throw Object.assign(new Error(unexpected ?? reason), { userMessage: message });
    },
    async installed(item) {
      const { results } = await runChecks(check, [item]);
      return results[0].status === 'installed';
    },
  };
}

function looksInstalled({ check: { host } }, entry, snapshot) {
  const content = Buffer.from('any');
  const hashes = Array(4).fill(createHash('sha256').update(content).digest('hex'));
  const receipt = Buffer.from(JSON.stringify({ version: PINS.control[host], hashes }));
  return {
    readFile: (file) => (file === `${CONTROL}\\${host}.json` ? receipt : content),
    snapshot: { ...snapshot, zwcadInstalls: [{ ...entry, control: CAD_LIBRARY }] },
  };
}

/**
 * Runs a task that must fail. Gives its error and the changes it made to the files, in order, those
 * that undo it included. `refuse` counts from 0: that change fails, once, as a locked file does.
 */
async function failing(files, task, refuse) {
  const { write, remove } = files;
  const changes = [];
  let count = 0;
  const watched = (name, change) => (file, data) => {
    if (count++ === refuse) throw new Error('locked');
    change(file, data);
    changes.push(`${name} ${file}`);
  };
  Object.assign(files, { write: watched('write', write), remove: watched('remove', remove) });
  try {
    const error = await task().then(
      () => assert.fail('the task did not fail'),
      (reason) => reason,
    );
    return { error, changes };
  } finally {
    Object.assign(files, { write, remove });
  }
}
const writes = (paths) => paths.map((file) => `write ${file}`);
const removals = (paths) => paths.map((file) => `remove ${file}`);

/** A PC whose Rhino row an earlier version, 1.0.0, installed. */
async function releasedRhino(t) {
  const fake = pc(t);
  const { files } = fake;
  await fake.apply(rowOf('blender'));
  files.write(OLD_PLUGIN, 'loaded');
  files.write(OLD_METADATA, 'version: 1.0.0\n');
  files.write(POINTER, '1.0.0\n');
  const hashes = await Promise.all([SENDER, OLD_PLUGIN, OLD_METADATA, POINTER].map(files.hash));
  files.write(RECEIPT, JSON.stringify({ version: '1.0.0', hashes }));
  return fake;
}

test('install, verify and remove on a fake PC, keeping sibling hosts and unrelated files', async (t) => {
  const { files, apply, installed } = pc(t);
  files.write('other.py', 'leave alone');
  for (const item of controls) {
    assert.equal(await installed(item), false);
    await apply(item);
    assert.ok(await installed(item));
  }
  for (const [i, item] of controls.entries()) {
    await apply(item, true);
    assert.equal(await installed(item), false);
    for (const other of controls.slice(i + 1)) assert.ok(await installed(other));
  }
  assert.deepEqual([...files.store.keys()], ['other.py']);
});

test('a matching file without an install receipt remains unowned', async (t) => {
  const { files, apply } = pc(t);
  const item = controls.find((x) => x.group === 'rhino');
  const path = expandPath('%LOCALAPPDATA%\\AccountSwitch\\control\\control.exe', {}, HOME);
  files.write(path, 'control.exe');
  await assert.rejects(apply(item));
  assert.deepEqual([...files.store.keys()], [path]);
});

test('upgrade the released Rhino package beside a loaded copy and roll back a failed switch', async (t) => {
  const { files, apply, installed } = await releasedRhino(t);
  const rhino = rowOf('rhino');
  const blender = rowOf('blender');
  assert.equal(await installed(rhino), false);

  const before = new Map(files.store);
  files.write(POINTER, 'other\n');
  await assert.rejects(apply(rhino), /WINDOW_CONTROL/);
  assert.equal(files.read(POINTER).toString(), 'other\n');
  files.write(POINTER, before.get(POINTER));

  const write = files.write;
  files.write = (file, data) => {
    if (file === RECEIPT && String(data) !== String(before.get(RECEIPT))) throw new Error('locked');
    write(file, data);
  };
  await assert.rejects(apply(rhino), /locked/);
  assert.deepEqual(files.store, before);
  files.write = write;

  await apply(rhino);
  assert.ok(await installed(rhino));
  assert.equal(files.read(POINTER).toString(), PINS.control.rhino + '\n');
  assert.equal(files.read(OLD_PLUGIN).toString(), 'loaded');
  await apply(rhino, true);
  assert.ok(await installed(blender));
  await apply(blender, true);
  assert.equal(files.store.size, 0);
});

test('a failed install removes what it wrote, the newest first', async (t) => {
  const { files, apply } = pc(t);
  const steps = [SENDER, PLUGIN, METADATA, POINTER, RECEIPT];
  for (const refuse of steps.keys()) {
    const { error, changes } = await failing(files, () => apply(rowOf('rhino')), refuse);
    assert.equal(error.message, 'locked');
    const written = steps.slice(0, refuse);
    assert.deepEqual(changes, [...writes(written), ...removals(written.toReversed())]);
    assert.equal(files.store.size, 0);
  }
});

test('a failed install leaves the sender of another row', async (t) => {
  const { files, apply, installed } = pc(t);
  await apply(rowOf('blender'));
  const { changes } = await failing(files, () => apply(rowOf('rhino')), 1);
  assert.deepEqual(changes, [`write ${PLUGIN}`, `remove ${PLUGIN}`]);
  assert.ok(await installed(rowOf('blender')));
});

test('a failed ZWCAD registration removes the files and puts an earlier receipt back', async (t) => {
  const { files, apply, installed, broken } = pc(t);
  const cad = rowOf('zwcad');
  const register = async () => {
    const { error, changes } = await failing(files, () => apply(cad));
    assert.equal(error.userMessage, 'ZWCAD 사용자 연결 설정을 바꾸지 못했습니다.');
    return changes.filter((change) => !change.includes('\\build-'));
  };
  broken.add('registry');
  assert.deepEqual(await register(), [
    ...writes([SENDER, CAD_LIBRARY, CAD_RECEIPT]),
    ...removals([CAD_RECEIPT, CAD_LIBRARY, SENDER]),
  ]);
  assert.equal(files.store.size, 0);

  broken.clear();
  await apply(cad);
  files.remove(CAD_LIBRARY);
  const before = new Map(files.store);
  broken.add('registry');
  assert.deepEqual(await register(), [
    ...writes([CAD_LIBRARY, CAD_RECEIPT]),
    ...removals([CAD_RECEIPT, CAD_LIBRARY]),
    `write ${CAD_RECEIPT}`,
  ]);
  assert.deepEqual(files.store, before);

  broken.clear();
  await apply(cad);
  assert.ok(await installed(cad));
});

test('without ZWCAD or its compiler nothing is installed', async (t) => {
  const { files, apply, broken } = pc(t);
  for (const [part, message] of [
    ['snapshot', '설치된 ZWCAD 전문가판을 찾지 못했습니다.'],
    ['compiler', '이 ZWCAD 버전에 맞는 연결 파일을 만들지 못했습니다.'],
  ]) {
    broken.add(part);
    const { error } = await failing(files, () => apply(rowOf('zwcad')));
    assert.equal(error.userMessage, message);
    assert.equal(files.store.size, 0);
    broken.clear();
  }
});

test('a receipt of an unknown version stops its own row and the others', async (t) => {
  const { files, apply } = pc(t);
  files.write(RECEIPT, JSON.stringify({ version: '9.9.9', hashes: [] }));
  for (const item of controls)
    for (const replace of [false, true]) {
      const { error, changes } = await failing(files, () => apply(item, replace));
      assert.equal(error.userMessage, '연결 설치 기록을 확인하십시오.');
      assert.deepEqual(changes, []);
    }
});

test('a failed upgrade puts the pointer back first, then removes its files, then the receipt', async (t) => {
  const { files, apply } = await releasedRhino(t);
  const before = new Map(files.store);
  const steps = [PLUGIN, METADATA, POINTER, RECEIPT];
  const undone = [
    [],
    removals([PLUGIN]),
    removals([METADATA, PLUGIN]),
    [`write ${POINTER}`, ...removals([METADATA, PLUGIN])],
  ];
  for (const refuse of steps.keys()) {
    const { error, changes } = await failing(files, () => apply(rowOf('rhino')), refuse);
    assert.equal(error.message, 'locked');
    assert.deepEqual(changes, [
      ...writes(steps.slice(0, refuse)),
      ...undone[refuse],
      `write ${RECEIPT}`,
    ]);
    assert.deepEqual(files.store, before);
  }
});

test('an upgrade keeps a file it did not write and one that was changed', async (t) => {
  const { files, apply } = await releasedRhino(t);
  files.write(METADATA, 'mine');
  let before = new Map(files.store);
  const foreign = await failing(files, () => apply(rowOf('rhino')));
  assert.equal(foreign.error.userMessage, '다른 연결 파일이 있어 덮어쓰지 않았습니다.');
  assert.deepEqual(foreign.changes, [`write ${PLUGIN}`, `remove ${PLUGIN}`, `write ${RECEIPT}`]);
  assert.deepEqual(files.store, before);

  files.remove(METADATA);
  files.write(OLD_PLUGIN, 'changed');
  before = new Map(files.store);
  const changed = await failing(files, () => apply(rowOf('rhino')));
  assert.equal(changed.error.userMessage, '연결 파일이 바뀌어 업데이트하지 않았습니다.');
  assert.deepEqual(changed.changes, []);
  assert.deepEqual(files.store, before);
});

test('a failed removal puts back what was removed, in the same order', async (t) => {
  const CLOSE = '프로그램을 닫은 뒤 빠른 연결 제거를 다시 시도하세요.';
  const rhino = await releasedRhino(t);
  await rhino.apply(rowOf('rhino'));
  const cad = pc(t);
  await cad.apply(rowOf('zwcad'));
  for (const [{ files, apply, installed }, item, steps] of [
    // The sender stays for Blender's row. The files of 1.0.0 go with the row that replaced them.
    [rhino, rowOf('rhino'), [PLUGIN, METADATA, POINTER, OLD_PLUGIN, OLD_METADATA, RECEIPT]],
    [cad, rowOf('zwcad'), [SENDER, CAD_LIBRARY, CAD_RECEIPT]],
  ]) {
    const before = new Map(files.store);
    for (const refuse of steps.keys()) {
      const { error, changes } = await failing(files, () => apply(item, true), refuse);
      assert.equal(error.userMessage, CLOSE);
      const removed = steps.slice(0, refuse);
      assert.deepEqual(changes, [...removals(removed), ...writes(removed)]);
      assert.deepEqual(files.store, before);
      assert.ok(await installed(item));
    }
  }

  const steps = [SENDER, CAD_LIBRARY, CAD_RECEIPT];
  cad.broken.add('registry');
  const { error, changes } = await failing(cad.files, () => cad.apply(rowOf('zwcad'), true));
  assert.equal(error.userMessage, CLOSE);
  assert.deepEqual(changes, [...removals(steps), ...writes(steps)]);
  assert.ok(await cad.installed(rowOf('zwcad')));
});

test('a locked library leaves the complete installation in place', async (t) => {
  const { files, apply, installed } = pc(t);
  const item = controls.find((x) => x.group === 'zwcad');
  await apply(item);
  const remove = files.remove;
  files.remove = (file) => {
    if (file.endsWith('.dll')) throw new Error('locked');
    remove(file);
  };
  await assert.rejects(apply(item, true));
  assert.ok(await installed(item));
});

test('a modified plugin is not deleted', async (t) => {
  const { files, apply } = pc(t);
  const item = controls.find((x) => x.group === 'rhino');
  await apply(item);
  const name = [...files.store.keys()].find((p) => p.endsWith('.rhp'));
  files.write(name, 'changed');
  await assert.rejects(apply(item, true));
  assert.equal(files.read(name).toString(), 'changed');
});

test('sender and listener sources agree with the local pipe contract', () => {
  const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const { oneOf } = JSON.parse(read('contracts/control.json'));
  assert.deepEqual(
    controls.map((c) => c.check.host).sort(),
    oneOf[0].properties.program.enum.sort(),
  );
  for (const file of ['shared/pipe.cs', 'blender/src/control.py', 'sender/src/main.rs']) {
    const s = read('src/control/' + file);
    assert.match(s, /AccountSwitch-control-/);
    assert.doesNotMatch(s, /TcpListener|TcpStream|socket\.socket|127\.0\.0\.1/);
    for (const field of ['ok', 'result', 'error']) assert.ok(s.includes(field));
  }
});
