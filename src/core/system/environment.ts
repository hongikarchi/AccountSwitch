import { posix, win32 } from 'node:path';
import { z } from 'zod';
import type { CommandRunner } from './command-types.ts';

// PATH and the user's settings as Windows has them now (SPEC 3.5 step 1). The engine keeps the PATH
// it started with, which goes stale when something is installed while it runs. Reading only: the
// one thing changed is the engine's own PATH, in memory.

export type Env = Record<string, string | undefined>;

/** Look a variable up the way Windows does, in any letter case. */
export function getEnv(env: Env, name: string) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** Replace PATH, also in a plain copy of the environment (where the key may read `Path`). */
export function setEnginePath(env: Env, value: string) {
  env[Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'] = value;
}

/** Fill in %NAME% variables. A variable nobody knows stays as it is, so no such file is found. */
export function expandPath(template: string, env: Env, home: string, documents?: string) {
  const fallback: Record<string, string> = {
    userprofile: home,
    appdata: win32.join(home, 'AppData', 'Roaming'),
    localappdata: win32.join(home, 'AppData', 'Local'),
    programfiles: 'C:\\Program Files',
    systemroot: 'C:\\Windows',
    documents: documents ?? win32.join(home, 'Documents'),
  };
  return template.replace(/%([^%]+)%/g, (whole, name: string) => {
    const lower = name.toLowerCase();
    if (lower === 'documents') return fallback.documents;
    // macOS templates (SPEC 3.12): the home the engine was given, whatever the environment says.
    if (lower === 'home') return home;
    return getEnv(env, name) || fallback[lower] || whole;
  });
}

const snapshotSchema = z.object({
  machinePath: z.string().nullable(),
  userPath: z.string().nullable(),
  /** `userVariables` of the `env` item. */
  pythonUtf8: z.string().nullable(),
  documents: z.string().nullable(),
  /** Scope name to policy, from `Get-ExecutionPolicy -List`. */
  executionPolicy: z.record(z.string(), z.string()),
  /**
   * Uninstall entries named Blender (SPEC 3.3). A shape nobody expected only loses this list, not the
   * PATH that the rest of the snapshot rebuilds.
   */
  blenderInstalls: z
    .array(
      z.object({
        name: z.string(),
        version: z.string().nullish(),
        location: z.string().nullish(),
      }),
    )
    .catch([]),
  /** ZWCAD's installs (SPEC 3.3). Null: they could not be read, which is not the same as none. */
  zwcadInstalls: z
    .array(
      z.object({
        /** The release, such as `2023`. */
        version: z.string(),
        location: z.string(),
        /** Every saved `ISAVEBAK` of this user's profiles, as `1,0`; empty when none is saved. */
        backup: z.string(),
        language: z.string().optional(),
        control: z.string().optional(),
      }),
    )
    .nullable()
    .catch(null),
  /** What starts for `ZWCAD.Application`, the COM name the connection uses. */
  zwcadCom: z.string().nullable().catch(null),
});
export type WindowsSnapshot = z.infer<typeof snapshotSchema>;

// .NET returns the two paths from HKLM\...\Session Manager\Environment and HKCU\Environment with
// their %VARIABLES% expanded. `reg query` would print them in the console code page, which breaks
// on a Korean user name, so the output is set to UTF-8 here. The Uninstall keys are only read, and a
// key that cannot be read must not cost the rest of the answer.
const UNINSTALL_KEY = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*';
const UNINSTALL_KEYS = [
  `'HKLM:\\${UNINSTALL_KEY}'`,
  `'HKLM:\\${UNINSTALL_KEY.replace('SOFTWARE\\', 'SOFTWARE\\WOW6432Node\\')}'`,
  `'HKCU:\\${UNINSTALL_KEY}'`,
].join(',');
const ZWCAD_KEY = 'HKLM:\\SOFTWARE\\ZWSOFT\\ZWCAD';
const SNAPSHOT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)',
  '$policy=@{}',
  'Get-ExecutionPolicy -List|ForEach-Object{$policy[$_.Scope.ToString()]=$_.ExecutionPolicy.ToString()}',
  '$blender=@()',
  `try{$blender=@(Get-ItemProperty -ErrorAction SilentlyContinue -Path ${UNINSTALL_KEYS}|` +
    "Where-Object{$_.DisplayName -like 'Blender*'}|" +
    'ForEach-Object{@{name=[string]$_.DisplayName;version=[string]$_.DisplayVersion;location=[string]$_.InstallLocation}})}catch{}',
  // Nothing here goes through COM, which could start ZWCAD. A release's languages are subkeys, and
  // a key that is not a release (ZRX) has no Location below it.
  '$zwcad=@();$zwcadCom=$null',
  `try{if(Test-Path '${ZWCAD_KEY}'){` +
    `$zwcad=@(Get-ChildItem '${ZWCAD_KEY}'|ForEach-Object{$release=$_.PSChildName;` +
    "Get-ChildItem $_.PSPath|ForEach-Object{$place=[string]$_.GetValue('Location');if($place){" +
    `$saved=@(Get-ItemProperty -ErrorAction SilentlyContinue -Path ('${ZWCAD_KEY.replace('HKLM:', 'HKCU:')}\\'+$release+'\\'+$_.PSChildName+'\\Profiles\\*\\Config')|` +
    'Where-Object{$null -ne $_.ISAVEBAK}|ForEach-Object{[string]$_.ISAVEBAK});' +
    "$key='HKCU:\\SOFTWARE\\ZWSOFT\\ZWCAD\\'+$release+'\\'+$_.PSChildName+'\\Applications\\AccountSwitchControl';" +
    '$c=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue;' +
    "$loader=if($c.MANAGED -eq 1 -and $c.LOADCTRLS -eq 2){[string]$c.LOADER}else{''};" +
    "@{version=$release;location=$place;language=$_.PSChildName;control=$loader;backup=($saved -join ',')}}}})}}catch{$zwcad=$null}",
  "try{$id=(Get-Item 'Registry::HKEY_CLASSES_ROOT\\ZWCAD.Application\\CLSID').GetValue('');" +
    "$zwcadCom=[string](Get-Item ('Registry::HKEY_CLASSES_ROOT\\CLSID\\'+$id+'\\LocalServer32')).GetValue('')}catch{}",
  "@{machinePath=[Environment]::GetEnvironmentVariable('Path','Machine');" +
    "userPath=[Environment]::GetEnvironmentVariable('Path','User');" +
    "pythonUtf8=[Environment]::GetEnvironmentVariable('PYTHONUTF8','User');" +
    "documents=[Environment]::GetFolderPath('MyDocuments');" +
    'executionPolicy=$policy;blenderInstalls=$blender;zwcadInstalls=$zwcad;zwcadCom=$zwcadCom}|ConvertTo-Json -Compress',
].join(';');
const SNAPSHOT_TIMEOUT_MS = 15000;

/** Undefined when PowerShell cannot answer; the caller then keeps what it has. */
export async function readWindowsSnapshot(run: CommandRunner, env: Env, home: string) {
  const result = await run({
    program: expandPath(
      '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      env,
      home,
    ),
    args: ['-NoProfile', '-NonInteractive', '-Command', SNAPSHOT_SCRIPT],
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  if (result.code !== 0) return undefined;
  try {
    return snapshotSchema.parse(JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))));
  } catch {
    return undefined;
  }
}

/** Machine then user, expanded, each folder once. Undefined when the registry gave nothing. */
export function rebuildPath({ machinePath, userPath }: WindowsSnapshot, env: Env, home: string) {
  const seen = new Set<string>();
  const folders = `${machinePath ?? ''};${userPath ?? ''}`
    .split(';')
    .map((folder) => expandPath(folder.trim().replace(/^"(.*)"$/, '$1'), env, home))
    .filter((folder) => {
      const key = folder.toLowerCase();
      if (!folder || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return folders.length ? folders.join(';') : undefined;
}

/** PowerShell by its full path, so nothing else called that can answer. */
export function powershellPath(env: Env, home: string) {
  return expandPath('%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', env, home);
}

const PROGRAM_EXTENSIONS = ['.exe', '.cmd', '.bat', '.com'];

/** The program's file inside one folder. Off Windows a program is a file of that very name. */
export function programInFolder(
  folder: string,
  program: string,
  exists: (path: string) => boolean,
  platform = 'win32',
) {
  if (platform !== 'win32') {
    const file = posix.join(folder, program);
    return exists(file) ? file : undefined;
  }
  return PROGRAM_EXTENSIONS.map((extension) => win32.join(folder, program + extension)).find(
    exists,
  );
}

/** The folders of PATH that mean something to an engine: a relative entry does not. */
export function pathFolders(env: Env, platform = 'win32') {
  const { delimiter, isAbsolute } = platform === 'win32' ? win32 : posix;
  return (getEnv(env, 'PATH') ?? '').split(delimiter).filter((folder) => isAbsolute(folder));
}

/**
 * PATH first, then the given folders. `skip`: files that do not count as the program (SPEC 3.12,
 * Apple's stub of git).
 */
export function locateProgram(
  program: string,
  folders: string[],
  env: Env,
  exists: (path: string) => boolean,
  platform = 'win32',
  skip: string[] = [],
) {
  const look = (folder: string) => {
    const file = programInFolder(folder, program, exists, platform);
    return file && !skip.includes(file) ? file : undefined;
  };
  for (const folder of pathFolders(env, platform)) {
    const file = look(folder);
    if (file) return { file, onPath: true };
  }
  for (const folder of folders) {
    const file = look(folder);
    if (file) return { file, onPath: false };
  }
  return undefined;
}

export function findProgram(
  program: string,
  folders: string[],
  env: Env,
  exists: (path: string) => boolean,
  platform = 'win32',
) {
  return locateProgram(program, folders, env, exists, platform)?.file;
}

/** Where user-scope programs go on macOS, and where Homebrew puts its own (SPEC 3.12). */
const MAC_PATH_FOLDERS = ['.local/bin', '.local/node/bin'];
const MAC_SYSTEM_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin'];

const samePosixFolder = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** Whether a folder is on a `:` list, ignoring a trailing slash. */
export function posixPathHasFolder(list: string | null | undefined, folder: string) {
  return (list ?? '').split(':').some((entry) => entry !== '' && samePosixFolder(entry, folder));
}

/**
 * SPEC 3.12: the engine's PATH on macOS is the one it started with, followed by the folders where
 * programs get installed that it lacks. Appended, so what the user already had is found first.
 */
export function macEnginePath(startPath: string | undefined, home: string) {
  const start = (startPath ?? '').split(':').filter(Boolean);
  const more = [
    ...MAC_PATH_FOLDERS.map((folder) => posix.join(home, folder)),
    ...MAC_SYSTEM_FOLDERS,
  ].filter((folder) => !start.some((entry) => samePosixFolder(entry, folder)));
  return [...start, ...more].join(':');
}

/** Whether a folder is on a `;` list, ignoring letter case and a trailing backslash. */
export function pathHasFolder(list: string | null | undefined, folder: string) {
  const normal = (value: string) =>
    value
      .trim()
      .replace(/[\\/]+$/, '')
      .toLowerCase();
  return (list ?? '').split(';').some((entry) => normal(entry) === normal(folder));
}
