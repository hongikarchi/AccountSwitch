import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { isSea, getAsset } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { blenderPaths } from './blender-place.ts';
import type { CheckDeps } from './checks.ts';
import {
  powershellPath,
  readWindowsSnapshot,
  type WindowsSnapshot,
} from '../system/environment.ts';
import { StepStop } from './install-deps.ts';
import type { StepContext } from './install-steps.ts';
import { BLENDER_PLACE, PINS } from './manifest.ts';
import type { ControlHost } from './types.ts';

const hosts: ControlHost[] = ['rhino', 'zwcad', 'blender'];
const base = '%LOCALAPPDATA%\\AccountSwitch\\control';
type Path = (name: string) => string;
const receipt = (host: ControlHost) => base + '\\' + host + '.json';
const sender = base + '\\control.exe';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const previousRhino = '1.0.0';

function filesFor(
  host: ControlHost,
  disk: CheckDeps,
  path: Path,
  pin: string = PINS.control[host],
) {
  switch (host) {
    case 'rhino': {
      const root = path('%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0\\accountswitch-control');
      const version = win32.join(root, pin);
      return [
        win32.join(version, 'net8.0', 'Control.rhp'),
        win32.join(version, 'manifest.yml'),
        win32.join(root, 'manifest.txt'),
      ];
    }
    case 'blender':
      return [
        blenderPaths(
          BLENDER_PLACE,
          disk,
          path,
        )(
          '%APPDATA%\\Blender Foundation\\Blender\\{series}\\scripts\\startup\\accountswitch_control.py',
        ),
      ];
    case 'zwcad':
      return [path(base + '\\AccountSwitch.Zwcad.dll')];
  }
}

function cad(snapshot?: WindowsSnapshot) {
  const com = snapshot?.zwcadCom?.toLowerCase();
  return snapshot?.zwcadInstalls?.find((i) =>
    com?.includes(win32.join(i.location, 'ZWCAD.exe').toLowerCase()),
  );
}

type Receipt = { version: string; hashes: string[]; retiredRhino?: string[] };

function readReceipt(host: ControlHost, marker?: Buffer): Receipt | undefined {
  if (!marker) return;
  const info = JSON.parse(marker.toString('utf8'));
  const legacy = host === 'rhino' && info.version === previousRhino;
  if ((!legacy && info.version !== PINS.control[host]) || !Array.isArray(info.hashes))
    fail('연결 설치 기록을 확인하십시오.');
  return info;
}

export function controlInstalled(
  host: ControlHost,
  disk: CheckDeps,
  path: Path,
  snapshot?: WindowsSnapshot,
) {
  const info = readReceipt(host, disk.readFile(path(receipt(host))));
  if (info?.version !== PINS.control[host]) return false;
  const files = filesFor(host, disk, path);
  if (host === 'zwcad' && cad(snapshot)?.control !== files[0]) return false;
  return [path(sender), ...files].every((file, i) => {
    const b = disk.readFile(file);
    return b && info.hashes[i] === hash(b);
  });
}

function asset(name: string) {
  return isSea()
    ? Buffer.from(getAsset('control/' + name))
    : readFileSync(fileURLToPath(new URL('../../../.build/control/' + name, import.meta.url)));
}

function fail(message: string): never {
  throw new StepStop('failed', 'WINDOW_CONTROL', message);
}

async function registration(
  ctx: StepContext,
  entry: NonNullable<ReturnType<typeof cad>>,
  file: string,
  remove: boolean,
  owned: boolean,
) {
  if (!/^\d{4}$/.test(entry.version) || !entry.language || !/^[\w-]+$/.test(entry.language))
    fail('ZWCAD 사용자 설정을 찾지 못했습니다.');
  const key = [
    'Software',
    'ZWSOFT',
    'ZWCAD',
    entry.version,
    entry.language,
    'Applications',
    'AccountSwitchControl',
  ].join('\\');
  const script = [
    "$ErrorActionPreference='Stop'",
    '$root=[Microsoft.Win32.Registry]::CurrentUser',
    '$name=$env:AS_CONTROL_KEY',
    '$dll=$env:AS_CONTROL_DLL',
    '$old=$root.OpenSubKey($name)',
    ...(owned ? [] : ["if($old){$old.Dispose();throw 'existing key'}"]),
    "if($old){try{if($old.GetValue('LOADER') -ne $dll){throw 'foreign key'}}finally{$old.Dispose()}}",
    remove
      ? 'if($old){$root.DeleteSubKey($name)}'
      : "$k=$root.CreateSubKey($name);try{$k.SetValue('LOADER',$dll);$k.SetValue('MANAGED',1);$k.SetValue('LOADCTRLS',2)}finally{$k.Dispose()}",
  ].join(';');
  const { env, home } = ctx.deps.check;
  const r = await ctx.exec(
    {
      program: powershellPath(env, home),
      args: ['-NoProfile', '-NonInteractive', '-Command', script],
      env: { ...ctx.childEnv(), AS_CONTROL_KEY: key, AS_CONTROL_DLL: file },
    },
    { label: 'ZWCAD 사용자 연결 등록' },
  );
  if (r.code !== 0) fail('ZWCAD 사용자 연결 설정을 바꾸지 못했습니다.');
}

async function buildCad(ctx: StepContext, location: string, load: typeof asset) {
  const { files } = ctx.deps;
  const folder = ctx.path(base + '\\build-' + randomUUID());
  const src = ['plugin.cs', 'pipe.cs'].map((n) => win32.join(folder, n));
  const out = win32.join(folder, 'AccountSwitch.Zwcad.dll');
  try {
    for (const file of src) files.write(file, load(win32.basename(file)));
    const refs = [
      'System.Windows.Forms',
      'System.Core',
      'System.Runtime.Serialization',
      'Microsoft.CSharp',
    ].map((n) => n + '.dll');
    for (const n of ['ZwManaged.dll', 'ZwDatabaseMgd.dll']) refs.push(win32.join(location, n));
    const result = await ctx.exec({
      program: ctx.path('%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
      args: [
        '/nologo',
        '/target:library',
        '/codepage:65001',
        ...refs.map((f) => '/r:' + f),
        '/out:' + out,
        ...src,
      ],
      env: ctx.childEnv(),
    });
    const data = files.read(out);
    if (result.code !== 0 || !data) fail('이 ZWCAD 버전에 맞는 연결 파일을 만들지 못했습니다.');
    return data;
  } finally {
    for (const f of [...src, out]) files.remove(f);
    files.removeEmptyFolder(folder);
  }
}

export async function installControl(ctx: StepContext, load = asset) {
  const { check } = ctx.item;
  if (check.kind !== 'window-control') throw new Error('Wrong step');
  const { host } = check;
  const { files, check: disk } = ctx.deps;
  const path = ctx.path;
  const names = filesFor(host, disk, path);
  const client = path(sender);
  const marker = path(receipt(host));
  const previous = files.read(marker);
  const info = readReceipt(host, previous);
  const version = PINS.control[host];
  const upgrade = host === 'rhino' && info?.version === previousRhino;
  const expected = info?.hashes ?? [];
  const siblings = hosts
    .filter((h) => h !== host)
    .map((h) => readReceipt(h, files.read(path(receipt(h)))))
    .filter((b) => !!b);
  const entry =
    host === 'zwcad' ? cad(await readWindowsSnapshot(disk.run, disk.env, disk.home)) : undefined;
  if (host === 'zwcad' && !entry) fail('설치된 ZWCAD 전문가판을 찾지 못했습니다.');
  if (upgrade) {
    const oldFiles = filesFor(host, disk, path, previousRhino);
    for (const [i, file] of [client, ...oldFiles].entries()) {
      const content = files.read(file);
      if (!content || hash(content) !== expected[i])
        fail('연결 파일이 바뀌어 업데이트하지 않았습니다.');
    }
  }
  if (ctx.replace) {
    // Only the verified files from our receipt, never a caller-supplied path.
    if (host === 'rhino' && info?.retiredRhino) {
      names.push(...filesFor(host, disk, path, previousRhino).slice(0, 2));
      expected.push(...info.retiredRhino);
    }
    const saved = new Map<string, Buffer>();
    for (const [i, file] of [client, ...names].entries()) {
      const content = files.read(file);
      if (!content || hash(content) !== expected[i])
        fail('연결 파일이 바뀌어 제거하지 않았습니다.');
      if (i !== 0 || !siblings.length) saved.set(file, content);
    }
    if (!previous) fail('설치 기록이 없습니다.');
    saved.set(marker, previous);
    try {
      for (const file of saved.keys()) files.remove(file);
      if (entry) await registration(ctx, entry, names[0], true, true);
    } catch {
      for (const [file, content] of saved) if (!files.read(file)) files.write(file, content);
      fail('프로그램을 닫은 뒤 빠른 연결 제거를 다시 시도하세요.');
    }
    for (const f of names) files.removeEmptyFolder(win32.dirname(f));
    files.removeEmptyFolder(path(base));
    return { ran: true };
  }
  const data: Buffer[] = [load('control.exe')];
  if (entry) data.push(await buildCad(ctx, entry.location, load));
  else if (host === 'blender') data.push(load('control.py'));
  else
    data.push(
      load('Control.rhp'),
      Buffer.from(
        [
          'name: accountswitch-control',
          'version: ' + version,
          'authors:',
          '  - AccountSwitch',
          'description: AccountSwitch window control',
          '',
        ].join('\n'),
      ),
      Buffer.from(version + '\n'),
    );
  const created: string[] = [];
  let oldManifest: Buffer | undefined;
  try {
    const targets = [client, ...names];
    for (const [i, file] of targets.entries()) {
      const existing = files.read(file);
      if (existing) {
        const digest = hash(existing);
        if (expected[i] !== digest && !(i === 0 && siblings.some((s) => s.hashes[0] === digest)))
          fail('다른 연결 파일이 있어 덮어쓰지 않았습니다.');
        if (upgrade && file !== client) {
          // The old receipt owns the shared pointer but no files in the new version folder.
          if (file !== names[2]) fail('다른 연결 파일이 있어 덮어쓰지 않았습니다.');
          files.write(file, data[i]);
          oldManifest = existing;
          continue;
        }
        data[i] = existing;
      }
      if (!existing) {
        files.write(file, data[i]);
        created.push(file);
      }
    }
    // Rhino can still hold the old plug-in open. Remove it with this row after shutdown.
    const retiredRhino = upgrade ? expected.slice(1, 3) : info?.retiredRhino;
    files.write(marker, JSON.stringify({ version, hashes: data.map(hash), retiredRhino }));
    created.push(marker);
    if (entry) await registration(ctx, entry, names[0], false, !!previous);
    return { ran: true, note: '프로그램을 다시 열면 빠른 연결이 시작됩니다.' };
  } catch (error) {
    if (oldManifest) files.write(names[2], oldManifest);
    for (const file of created.reverse()) files.remove(file);
    if (previous) files.write(marker, previous);
    throw error;
  }
}
