import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { isSea, getAsset } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { blenderPaths } from './blender-place.ts';
import type { CheckDeps } from './check-deps.ts';
import {
  powershellPath,
  readWindowsSnapshot,
  type WindowsSnapshot,
} from '../system/environment.ts';
import { StepStop, type StepContext } from './install-context.ts';
import type { InstallFiles } from './install-deps.ts';
import { BLENDER_PLACE, PINS } from './manifest.ts';
import type { ControlHost } from './types.ts';

const hosts: ControlHost[] = ['rhino', 'zwcad', 'blender'];
const base = '%LOCALAPPDATA%\\AccountSwitch\\control';
type Path = (name: string) => string;
const receipt = (host: ControlHost) => base + '\\' + host + '.json';
const sender = base + '\\control.exe';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
// Every use of this name and of `retiredRhino` goes with it.
export const previousRhino = '1.0.0';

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

/** One program's files, its receipt and what the others hold, before anything changes. */
async function readControl(ctx: StepContext, host: ControlHost) {
  const { files, check: disk } = ctx.deps;
  const names = filesFor(host, disk, ctx.path);
  const marker = ctx.path(receipt(host));
  const previous = files.read(marker);
  const info = readReceipt(host, previous);
  const siblings = hosts
    .filter((h) => h !== host)
    .map((h) => readReceipt(h, files.read(ctx.path(receipt(h)))))
    .filter((b) => !!b);
  const entry =
    host === 'zwcad' ? cad(await readWindowsSnapshot(disk.run, disk.env, disk.home)) : undefined;
  if (host === 'zwcad' && !entry) fail('설치된 ZWCAD 전문가판을 찾지 못했습니다.');
  const expected = info?.hashes ?? [];
  return {
    host,
    client: ctx.path(sender),
    names,
    marker,
    previous,
    info,
    /** The hashes of our receipt: of the sender, then of `names`. */
    expected,
    /** The sender is shared: ours by any row's receipt. */
    senders: [expected[0], ...siblings.map((s) => s.hashes[0])],
    shared: siblings.length > 0,
    entry,
  };
}
type Control = Awaited<ReturnType<typeof readControl>>;

/** The files with their contents, or a stop when one is not what the receipt says. */
function readUnchanged(files: InstallFiles, paths: string[], expected: string[], message: string) {
  const contents = new Map<string, Buffer>();
  for (const [i, file] of paths.entries()) {
    const content = files.read(file);
    if (!content || hash(content) !== expected[i]) fail(message);
    contents.set(file, content);
  }
  return contents;
}

/** Writes a missing file, keeps one whose hash is in `ours` and refuses any other. */
function put(
  files: InstallFiles,
  file: string,
  data: Buffer,
  ours: string[],
  created: string[],
): Buffer {
  const existing = files.read(file);
  if (!existing) {
    files.write(file, data);
    created.push(file);
    return data;
  }
  if (!ours.includes(hash(existing))) fail('다른 연결 파일이 있어 덮어쓰지 않았습니다.');
  return existing;
}

/** What the sender and then each of `names` hold in this version. */
async function newContents(
  ctx: StepContext,
  { host, entry }: Control,
  load: typeof asset,
): Promise<Buffer[]> {
  const client = load('control.exe');
  if (entry) return [client, await buildCad(ctx, entry.location, load)];
  if (host === 'blender') return [client, load('control.py')];
  const version = PINS.control[host];
  const metadata = [
    'name: accountswitch-control',
    'version: ' + version,
    'authors:',
    '  - AccountSwitch',
    'description: AccountSwitch window control',
    '',
  ].join('\n');
  return [client, load('Control.rhp'), Buffer.from(metadata), Buffer.from(version + '\n')];
}

export async function installControl(ctx: StepContext, load = asset) {
  const { check } = ctx.item;
  if (check.kind !== 'window-control') throw new Error('Wrong step');
  const { files, check: disk } = ctx.deps;
  const control = await readControl(ctx, check.host);
  const { host, client, info, expected } = control;
  const old = host === 'rhino' && info?.version === previousRhino;
  if (old) {
    const oldFiles = filesFor(host, disk, ctx.path, previousRhino);
    const message = '연결 파일이 바뀌어 업데이트하지 않았습니다.';
    readUnchanged(files, [client, ...oldFiles], expected, message);
  }
  if (ctx.replace) {
    await removeControl(ctx, control);
    return { ran: true };
  }
  const data = await newContents(ctx, control, load);
  if (old) updateRhino(files, control, data);
  else await addControl(ctx, control, data);
  return { ran: true, note: '프로그램을 다시 열면 빠른 연결이 시작됩니다.' };
}

async function addControl(ctx: StepContext, control: Control, data: Buffer[]) {
  const { files } = ctx.deps;
  const { host, client, names, marker, previous, info, expected, senders, entry } = control;
  const created: string[] = [];
  try {
    const hashes = [client, ...names].map((file, i) =>
      hash(put(files, file, data[i], i === 0 ? senders : [expected[i]], created)),
    );
    const { retiredRhino } = info ?? {};
    files.write(marker, JSON.stringify({ version: PINS.control[host], hashes, retiredRhino }));
    created.push(marker);
    if (entry) await registration(ctx, entry, names[0], false, !!previous);
  } catch (error) {
    for (const file of created.reverse()) files.remove(file);
    if (previous) files.write(marker, previous);
    throw error;
  }
}

// Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
/** Puts this version beside 1.0.0 and points Rhino's next start at it. */
function updateRhino(files: InstallFiles, control: Control, data: Buffer[]) {
  const { client, names, marker, previous, expected, senders } = control;
  const [plugin, metadata, pointer] = names;
  const created: string[] = [];
  let oldPointer: Buffer | undefined;
  try {
    const kept = put(files, client, data[0], senders, created);
    // The old receipt owns the shared pointer but no files in the new version folder.
    put(files, plugin, data[1], [], created);
    put(files, metadata, data[2], [], created);
    // So `put` keeps it, and it is replaced here.
    const current = put(files, pointer, data[3], [expected[3]], created);
    if (current !== data[3]) {
      files.write(pointer, data[3]);
      oldPointer = current;
    }
    const hashes = [kept, ...data.slice(1)].map(hash);
    // Rhino can still hold the old plug-in open. Remove it with this row after shutdown.
    const retiredRhino = expected.slice(1, 3);
    files.write(marker, JSON.stringify({ version: PINS.control.rhino, hashes, retiredRhino }));
  } catch (error) {
    // The pointer first: it must never name a version whose files are gone.
    if (oldPointer) files.write(pointer, oldPointer);
    for (const file of created.reverse()) files.remove(file);
    if (previous) files.write(marker, previous);
    throw error;
  }
}

async function removeControl(ctx: StepContext, control: Control) {
  const { files, check: disk } = ctx.deps;
  const { host, client, marker, previous, info, shared, entry } = control;
  const names = [...control.names];
  const expected = [...control.expected];
  // Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
  if (host === 'rhino' && info?.retiredRhino) {
    names.push(...filesFor(host, disk, ctx.path, previousRhino).slice(0, 2));
    expected.push(...info.retiredRhino);
  }
  // Only the verified files from our receipt, never a caller-supplied path.
  const message = '연결 파일이 바뀌어 제거하지 않았습니다.';
  const saved = readUnchanged(files, [client, ...names], expected, message);
  if (shared) saved.delete(client);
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
  files.removeEmptyFolder(ctx.path(base));
}
