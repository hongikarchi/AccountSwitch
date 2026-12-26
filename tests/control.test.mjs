import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog, PINS } from '../src/core/setup/manifest.ts';
import { controlInstalled, installControl } from '../src/core/setup/window-control.ts';
import { expandPath } from '../src/core/system/environment.ts';
import { actionFor, installAll, installPlan, missingItems } from '../src/ui/setup/setup-logic.ts';
import { confirmationsFor, stepFromGroup } from '../src/ui/setup/setup-sentences.ts';
import { APPDATA, LOCAL, memoryFiles, HOME, ok } from './helpers/setup-install-helpers.mjs';

const controls = catalog.items.filter((item) => item.check.kind === 'window-control');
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

function pc() {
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
    machinePath: null,
    userPath: null,
    pythonUtf8: null,
    documents: null,
    executionPolicy: {},
  };
  const path = (name) => expandPath(name, {}, HOME);
  const check = {
    env: {},
    home: HOME,
    run: async () => ok(JSON.stringify(snapshot)),
    exists: (file) => files.store.has(file),
    listFolders: () => [],
    readFile: files.read,
  };
  const ctx = {
    deps: { files, check },
    path,
    childEnv: () => ({}),
    exec: async ({ program, args, env }) => {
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
    },
  };
  return {
    files,
    apply: (item, replace = false) =>
      installControl({ ...ctx, item, replace }, (name) => Buffer.from(name)),
    installed: (item) => controlInstalled(item.check.host, check, path, snapshot),
  };
}

test('install, verify and remove on a fake PC, keeping sibling hosts and unrelated files', async () => {
  const { files, apply, installed } = pc();
  files.write('other.py', 'leave alone');
  for (const item of controls) {
    assert.equal(installed(item), false);
    await apply(item);
    assert.ok(installed(item));
  }
  for (const [i, item] of controls.entries()) {
    await apply(item, true);
    assert.equal(installed(item), false);
    for (const other of controls.slice(i + 1)) assert.ok(installed(other));
  }
  assert.deepEqual([...files.store.keys()], ['other.py']);
});

test('a matching file without an install receipt remains unowned', async () => {
  const { files, apply } = pc();
  const item = controls.find((x) => x.group === 'rhino');
  const path = expandPath('%LOCALAPPDATA%\\AccountSwitch\\control\\control.exe', {}, HOME);
  files.write(path, 'control.exe');
  await assert.rejects(apply(item));
  assert.deepEqual([...files.store.keys()], [path]);
});

test('upgrade the released Rhino package beside a loaded copy and roll back a failed switch', async () => {
  const { files, apply, installed } = pc();
  const rhino = controls.find((x) => x.group === 'rhino');
  const blender = controls.find((x) => x.group === 'blender');
  const root = APPDATA + '\\McNeel\\Rhinoceros\\packages\\8.0\\accountswitch-control';
  const base = LOCAL + '\\AccountSwitch\\control';
  const marker = base + '\\rhino.json';
  const pointer = root + '\\manifest.txt';
  const old = root + '\\1.0.0\\net8.0\\Control.rhp';
  const metadata = root + '\\1.0.0\\manifest.yml';
  await apply(blender);
  files.write(old, 'loaded');
  files.write(metadata, 'version: 1.0.0\n');
  files.write(pointer, '1.0.0\n');
  const hashes = await Promise.all(
    [base + '\\control.exe', old, metadata, pointer].map(files.hash),
  );
  files.write(marker, JSON.stringify({ version: '1.0.0', hashes }));
  assert.equal(installed(rhino), false);

  const before = new Map(files.store);
  files.write(pointer, 'other\n');
  await assert.rejects(apply(rhino), /WINDOW_CONTROL/);
  assert.equal(files.read(pointer).toString(), 'other\n');
  files.write(pointer, before.get(pointer));

  const write = files.write;
  files.write = (file, data) => {
    if (file === marker && data !== before.get(marker)) throw new Error('locked');
    write(file, data);
  };
  await assert.rejects(apply(rhino), /locked/);
  assert.deepEqual(files.store, before);
  files.write = write;

  await apply(rhino);
  assert.ok(installed(rhino));
  assert.equal(files.read(pointer).toString(), PINS.control.rhino + '\n');
  assert.equal(files.read(old).toString(), 'loaded');
  await apply(rhino, true);
  assert.ok(installed(blender));
  await apply(blender, true);
  assert.equal(files.store.size, 0);
});

test('a locked library leaves the complete installation in place', async () => {
  const { files, apply, installed } = pc();
  const item = controls.find((x) => x.group === 'zwcad');
  await apply(item);
  const remove = files.remove;
  files.remove = (file) => {
    if (file.endsWith('.dll')) throw new Error('locked');
    remove(file);
  };
  await assert.rejects(apply(item, true));
  assert.ok(installed(item));
});

test('a modified plugin is not deleted', async () => {
  const { files, apply } = pc();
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
