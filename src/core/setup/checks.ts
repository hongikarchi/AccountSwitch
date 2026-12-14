import { readFile } from 'node:fs/promises';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { codexEnvironment, executable, subscriptionEnvironment } from '../cli.ts';
import { runCommand, type CommandRequest, type CommandRunner } from './commands.ts';
import {
  expandPath,
  getEnv,
  locateProgram,
  macEnginePath,
  pathHasFolder,
  readWindowsSnapshot,
  rebuildPath,
  setEnginePath,
  type Env,
  type WindowsSnapshot,
} from './environment.ts';
import { blenderPaths, findBlender, isOlderAddon, isOlderVersion } from './blender-place.ts';
import { hasBlenderStartupScript } from './blender-startup.ts';
import { stuckClaudeUpdate, stuckMessage } from './claude-update.ts';
import { aiReader, paseoHome, readPrefs } from './ai-settings-pc.ts';
import { loadAiContent } from './ai-content.ts';
import {
  pendingRows,
  planAiSettings,
  planDetail,
  planSummary,
  type PlannedRow,
} from './ai-settings.ts';
import { catalogFor } from './manifest.ts';
import { hasStartupCommand, readOnlyWarningOn } from './rhino-xml.ts';
import { rhinomcpLauncher } from './rhinomcp-launcher.ts';
import { keepRunningState } from './paseo-desktop.ts';
import { hasRoleNote } from './role-note.ts';
import {
  codexCleanUp,
  leaningMessage,
  programNames,
  sharedClaudeServers,
  type LeaningProject,
} from './shared-mcp.ts';
import { onTerminalPath, profileFile } from './shell-profile.ts';
import type { CheckPart, CheckReport, CheckResult, CheckSpec, SetupItem } from './types.ts';

// The checks of SPEC 3.3. Strictly read only: they look at files and run version commands. They
// never install, never write the registry or a setting, and never read credentials. The one thing
// they change is the engine's own PATH in memory (SPEC 3.5 step 1).

export interface CheckDeps {
  platform: string;
  run: CommandRunner;
  /** The engine's environment; only PATH is ever replaced. */
  env: Env;
  /**
   * macOS: the PATH the engine started with, the login shell's (SPEC 3.12). The engine's own PATH
   * is rebuilt from it, and it tells what a new terminal already finds.
   */
  startPath?: string;
  home: string;
  exists: (path: string) => boolean;
  /** Names of the folders directly inside a folder; empty when it cannot be read. */
  listFolders: (path: string) => string[];
  /** Names of the files directly inside a folder; empty when it cannot be read. */
  listFiles: (path: string) => string[];
  /** AccountSwitch's data folder, where the AI work settings keep the user's choices (SPEC 3.11). */
  dataDirectory?: string;
  /** Undefined when the file cannot be read. */
  readFile: (path: string) => Buffer | undefined;
  /** The same without holding up the engine: for a project folder, which can be on a slow drive. */
  readFileLater: (path: string) => Promise<Buffer | undefined>;
  executable: (provider: 'claude-cli' | 'codex-cli') => string | undefined;
  /** `DefaultLogin.exclusive('claude-cli', task)`: one at a time with account switches. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** How many commands may run at once. */
  concurrency: number;
  timeouts: { commandMs: number; pipMs: number; mcpLockWaitMs: number; projectsMs: number };
}

export const DEFAULT_TIMEOUTS: CheckDeps['timeouts'] = {
  commandMs: 15000,
  pipMs: 30000,
  mcpLockWaitMs: 60000,
  projectsMs: 5000,
};

/**
 * `existsSync` follows a link, and says false for an app-execution alias in WindowsApps (measured on
 * winget's: `lstat` works, and starting it works). So a link that is there counts as there.
 */
export function pathExists(path: string) {
  if (existsSync(path)) return true;
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function entriesOf(path: string, folders: boolean) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => (folders ? entry.isDirectory() : entry.isFile()))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Names of the files directly inside a folder; empty when it cannot be read. */
export const listFiles = (path: string) => entriesOf(path, false);
/** Names of the folders directly inside a folder; empty when it cannot be read. */
export const listFolders = (path: string) => entriesOf(path, true);

export function realCheckDeps(
  options: Pick<CheckDeps, 'exclusive'> & Partial<CheckDeps>,
): CheckDeps {
  return {
    platform: process.platform,
    run: runCommand,
    env: process.env,
    startPath: getEnv(options.env ?? process.env, 'PATH'),
    home: homedir(),
    exists: pathExists,
    listFolders,
    listFiles,
    readFile: (path) => {
      try {
        return readFileSync(path);
      } catch {
        return undefined;
      }
    },
    readFileLater: (path) => readFile(path).catch(() => undefined),
    executable,
    concurrency: 6,
    timeouts: DEFAULT_TIMEOUTS,
    ...options,
  };
}

/** The engine's PATH on macOS (SPEC 3.12): no command runs, so it can be set at any moment. */
export function refreshMacPath(deps: CheckDeps) {
  setEnginePath(deps.env, macEnginePath(deps.startPath, deps.home));
}

/** Rebuild the engine's PATH from the registry; a failed read keeps the PATH it had. */
export async function refreshEnginePath(deps: CheckDeps) {
  if (deps.platform === 'darwin') {
    refreshMacPath(deps);
    return { snapshot: undefined, refreshed: true };
  }
  const snapshot = await readWindowsSnapshot(deps.run, deps.env, deps.home);
  const path = snapshot && rebuildPath(snapshot, deps.env, deps.home);
  if (path) setEnginePath(deps.env, path);
  return { snapshot, refreshed: !!path };
}

/** Whether a found version satisfies a pin: `latest`, `24.x`, `>=22`, or an exact version. */
export function versionMatches(pinned: string | null, found: string) {
  if (pinned === null || pinned === 'latest') return true;
  if (pinned.endsWith('.x')) return found.startsWith(pinned.slice(0, -1));
  if (pinned.startsWith('>=')) return newestFirst(found, pinned.slice(2)) <= 0;
  return found === pinned;
}

/** Normalized as PyPI does: `Pillow`, `python_dotenv` and `python-dotenv` compare by this. */
const packageKey = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, '-');

/** Newest first, comparing the numbers in version names. */
const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true });

/** The newest version folder under `root`, the folders a Yak package installs into. */
function newestVersionFolder(listFolders: (path: string) => string[], root: string) {
  return listFolders(root)
    .filter((name) => /^\d/.test(name))
    .sort(newestFirst)[0];
}

/**
 * Whether userpref.blend lists an add-on module, without starting Blender. Blender keeps a
 * NUL-terminated module name for each enabled add-on (measured on 5.1 and 5.2), so this is a search
 * of the bytes. Undefined: not a plain .blend (a compressed one), so it cannot be told.
 */
export function blendListsModule(file: Buffer, module: string) {
  if (file.subarray(0, 7).toString('latin1') !== 'BLENDER') return undefined;
  return file.includes(Buffer.from(module + '\0', 'latin1'));
}

interface Context {
  deps: CheckDeps;
  snapshot?: WindowsSnapshot;
  /** A slot among the commands that may run at once. */
  run: CommandRunner;
  childEnv: NodeJS.ProcessEnv;
  path: (template: string) => string;
  /** After an install: a file alone (`orFilesExist`) does not count (SPEC 3.4). */
  requireCommand: boolean;
}

type Outcome = Omit<CheckResult, 'id' | 'pinnedVersion'>;

const STUCK = '응답이 없어 확인하지 못했어요. 다시 확인해 보세요.';

/** How the engine's computer joins paths: every path here is one of that computer. */
const pathsOf = (deps: Pick<CheckDeps, 'platform'>) => (deps.platform === 'win32' ? win32 : posix);

/** PATH first, then the item's known folders. `skip`: files that do not count (SPEC 3.12). */
function resolveProgram(
  context: Context,
  program: string,
  knownFolders: string[],
  skip: string[] = [],
) {
  const { deps } = context;
  return locateProgram(
    program,
    knownFolders.map(context.path),
    deps.env,
    deps.exists,
    deps.platform,
    skip,
  );
}

function firstGroup(pattern: string | undefined, text: string) {
  return pattern ? new RegExp(pattern, 'm').exec(text)?.[1] : undefined;
}

const commandOf = (context: Context, program: string, args: string[], timeoutMs: number) =>
  ({ program, args, timeoutMs, env: context.childEnv }) satisfies CommandRequest;

/** SPEC 3.12: the selector answers, and the folder it names holds the tool. Reads only. */
async function developerToolsThere(
  context: Context,
  tools: NonNullable<Extract<CheckSpec, { kind: 'command' }>['developerTools']>,
) {
  const result = await context.run(
    commandOf(context, tools.selector, ['-p'], context.deps.timeouts.commandMs),
  );
  const folder = result.code === 0 ? result.stdout.trim() : '';
  return !!folder && context.deps.exists(posix.join(folder, tools.tool));
}

async function checkCommand(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'command' }>,
  pinned: string | null,
): Promise<Outcome> {
  const alsoFile =
    !context.requireCommand &&
    spec.orFilesExist?.some((file) => context.deps.exists(context.path(file)));
  const fallback: Outcome | undefined = alsoFile ? { status: 'installed' } : undefined;
  let foundVersion: string | undefined;
  let notOnPath = false;
  // Apple's stub would open an install window, so without the tools it is not looked at at all.
  const skip =
    spec.developerTools && !(await developerToolsThere(context, spec.developerTools))
      ? [spec.developerTools.stub]
      : [];
  for (const [index, command] of spec.commands.entries()) {
    const program = resolveProgram(context, command.program, spec.knownFolders, skip);
    if (!program) return fallback ?? { status: 'missing' };
    notOnPath ||= !program.onPath;
    const result = await context.run(
      commandOf(context, program.file, command.args, context.deps.timeouts.commandMs),
    );
    if (result.timedOut) return fallback ?? { status: 'timeout', message: STUCK };
    if (result.spawnError && result.spawnError !== 'ENOENT')
      return fallback ?? { status: 'error', message: '프로그램을 실행하지 못했어요.' };
    if (result.code !== 0) return fallback ?? { status: 'missing' };
    if (index === 0)
      foundVersion = firstGroup(command.versionPattern, result.stdout + '\n' + result.stderr);
  }
  const extra = {
    ...(foundVersion ? { foundVersion } : {}),
    ...(notOnPath ? { notOnPath } : {}),
  };
  if (foundVersion && !versionMatches(spec.acceptVersion ?? pinned, foundVersion))
    return { status: 'version-mismatch', ...extra };
  return { status: 'installed', ...extra };
}

async function checkCli(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'cli' }>,
): Promise<Outcome> {
  const program = context.deps.executable(spec.provider);
  if (!program) {
    const stuck =
      spec.provider === 'claude-cli' && context.deps.platform === 'win32'
        ? stuckClaudeUpdate(context.deps.home, context.deps)
        : undefined;
    return stuck
      ? { status: 'missing', message: stuckMessage(stuck.version) }
      : { status: 'missing' };
  }
  // Installed is decided by the file; the version is only reported when the CLI answers.
  const result = await context.run(
    commandOf(context, program, ['--version'], context.deps.timeouts.commandMs),
  );
  const foundVersion =
    result.code === 0 ? firstGroup(spec.versionPattern, result.stdout) : undefined;
  return { status: 'installed', ...(foundVersion ? { foundVersion } : {}) };
}

function checkEnvironment(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'environment' }>,
): Outcome {
  const { snapshot } = context;
  if (!snapshot)
    return { status: 'error', message: 'Windows 설정을 읽지 못했어요. 다시 확인해 보세요.' };
  const policies = snapshot.executionPolicy;
  const allowed = (policy: string | undefined) => !!policy && spec.allowedPolicies.includes(policy);
  // A group policy wins over CurrentUser, and the user cannot change it from here (SPEC 3.5).
  const enforced = [policies.MachinePolicy, policies.UserPolicy].find(
    (policy) => policy && policy !== 'Undefined',
  );
  const scriptsOk = enforced ? allowed(enforced) : allowed(policies.CurrentUser);
  const parts: CheckPart[] = [
    { id: 'execution-policy', label: '스크립트 실행 허용', ok: scriptsOk },
    {
      id: 'user-path',
      label: '프로그램 경로',
      ok: pathHasFolder(snapshot.userPath, context.path(spec.userPathFolder)),
    },
    {
      id: 'python-utf8',
      label: '한글 깨짐 방지',
      ok: snapshot.pythonUtf8 === spec.userVariables.PYTHONUTF8,
    },
  ];
  return {
    status: parts.every((part) => part.ok) ? 'installed' : 'missing',
    parts,
    ...(enforced && !scriptsOk
      ? { message: '회사나 학교의 정책이 스크립트 실행을 막고 있어요. 관리자에게 문의하세요.' }
      : {}),
  };
}

async function checkPip(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'pip' }>,
): Promise<Outcome> {
  const launcher = resolveProgram(context, spec.launcher, spec.knownFolders);
  if (!launcher) return { status: 'missing', missingPackages: spec.packages };
  const result = await context.run(
    commandOf(
      context,
      launcher.file,
      [`-${spec.python}`, '-m', 'pip', '--disable-pip-version-check', 'show', ...spec.packages],
      context.deps.timeouts.pipMs,
    ),
  );
  if (result.timedOut) return { status: 'timeout', message: STUCK };
  // pip exits 1 when none is found; each one found prints a `Name:` line whatever the exit code.
  const found = new Set(
    [...result.stdout.matchAll(/^Name:\s*(.+)$/gm)].map((match) => packageKey(match[1])),
  );
  const missing = spec.packages.filter((name) => !found.has(packageKey(name)));
  return missing.length ? { status: 'missing', missingPackages: missing } : { status: 'installed' };
}

/** Prints `Name: <package>` for each one this Python finds; it needs no pip (SPEC 3.12). */
export const FIND_PACKAGES = [
  'import sys',
  'import importlib.metadata as metadata',
  'for name in sys.argv[1:]:',
  '    try:',
  '        metadata.distribution(name)',
  '    except Exception:',
  '        continue',
  "    print('Name: ' + name)",
].join('\n');

async function checkPythonPackages(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'python-packages' }>,
): Promise<Outcome> {
  const python = resolveProgram(context, spec.program, spec.knownFolders);
  if (!python) return { status: 'missing', missingPackages: spec.packages };
  const result = await context.run(
    commandOf(
      context,
      python.file,
      ['-c', FIND_PACKAGES, ...spec.packages],
      context.deps.timeouts.pipMs,
    ),
  );
  if (result.timedOut) return { status: 'timeout', message: STUCK };
  if (result.code !== 0)
    return { status: 'error', message: 'Python을 실행하지 못했어요. 다시 확인해 보세요.' };
  const found = new Set(
    [...result.stdout.matchAll(/^Name:\s*(.+)$/gm)].map((match) => packageKey(match[1])),
  );
  const missing = spec.packages.filter((name) => !found.has(packageKey(name)));
  return missing.length ? { status: 'missing', missingPackages: missing } : { status: 'installed' };
}

/** SPEC 3.12: whether new terminals find the folders. Reads the shell profile, nothing else. */
function checkShellPath(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'shell-path' }>,
): Outcome {
  const { deps } = context;
  const file = profileFile(deps.env, deps.home, deps.exists);
  const profile = file ? deps.readFile(file)?.toString('utf8') : undefined;
  const parts: CheckPart[] = spec.folders.map((folder) => ({
    id: 'user-path',
    label: '프로그램 경로',
    ok: onTerminalPath(context.path(folder), deps.startPath, profile, deps.home),
  }));
  return { status: parts.every((part) => part.ok) ? 'installed' : 'missing', parts };
}

function checkVersionedFolder(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'versioned-folder' }>,
): Outcome {
  const root = context.path(spec.root);
  if (!spec.version) {
    const newest = newestVersionFolder(context.deps.listFolders, root);
    const complete =
      newest && (!spec.marker || context.deps.exists(win32.join(root, newest, spec.marker)));
    return complete ? { status: 'installed', foundVersion: newest } : { status: 'missing' };
  }
  const wanted = win32.join(root, spec.version, ...(spec.marker ? [spec.marker] : []));
  if (context.deps.exists(wanted)) return { status: 'installed', foundVersion: spec.version };
  const others = context.deps
    .listFolders(root)
    .filter((name) => /^\d/.test(name) && name !== spec.version)
    .sort(newestFirst);
  return others.length
    ? { status: 'version-mismatch', foundVersion: others[0] }
    : { status: 'missing' };
}

/** Inside the account-switch lock, and giving up rather than waiting forever for that lock. */
function insideLock<T>(deps: CheckDeps, task: () => Promise<T>) {
  return new Promise<T | undefined>((resolve, reject) => {
    let abandoned = false;
    const waiting = setTimeout(() => {
      abandoned = true;
      resolve(undefined);
    }, deps.timeouts.mcpLockWaitMs);
    deps
      .exclusive(async () => {
        if (abandoned) return undefined;
        clearTimeout(waiting);
        return task();
      })
      .then(resolve, reject);
  });
}

/** Both programs' settings files; a program that is not there has nothing to remove (SPEC 3.3). */
async function checkSharedMcp({ deps, path }: Context): Promise<Outcome> {
  const { join } = pathsOf(deps);
  const names: string[] = [];
  let projects: LeaningProject[] = [];
  if (deps.executable('claude-cli')) {
    // Inside the lock so the read never meets an account switch rewriting the file (SPEC 3.7).
    const read = await insideLock(deps, async () => ({
      config: deps.readFile(join(deps.home, '.claude.json')),
    }));
    if (!read) return { status: 'timeout', message: '계정 전환이 끝나지 않아 확인하지 못했어요.' };
    const found = read.config ? sharedClaudeServers(read.config, path) : {};
    if (!found) return { status: 'error', message: 'Claude Code 설정 파일을 읽지 못했어요.' };
    names.push(...Object.keys(found));
  }
  if (deps.executable('codex-cli')) {
    const file = join(deps.home, '.codex', 'config.toml');
    const config = deps.readFile(file);
    if (config) {
      const { readFileLater, timeouts } = deps;
      const codex = await codexCleanUp(config, file, path, readFileLater, timeouts.projectsMs);
      names.push(...Object.keys(codex.remove));
      projects = codex.projects;
    }
  }
  if (!names.length && !projects.length) return { status: 'installed' };
  const message = [
    projects.length && leaningMessage(projects, !!deps.executable('claude-cli')),
    names.length && `지우면 연결 파일이 없는 프로젝트에서 ${programNames(names)} 연결이 끊겨요.`,
  ];
  return {
    status: 'version-mismatch',
    message: message.filter(Boolean).join(' '),
    ...(names.length ? {} : { projectsFirst: true }),
  };
}

/**
 * A Blender outside the known folder, from the registry only: it is never started, and winget's
 * `uninstallPrevious` could remove it (SPEC 3.3). An entry whose folder has no `blender.exe` is a
 * leftover of an uninstall. Without a snapshot the answer is unknown, so it must not read as missing.
 */
function blenderElsewhere(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'blender' }>,
): Outcome {
  if (!context.snapshot)
    return { status: 'error', message: 'Blender가 있는지 확인하지 못했어요. 다시 확인해 보세요.' };
  const name = new RegExp(spec.uninstallNamePattern, 'i');
  const found = context.snapshot.blenderInstalls
    .filter((entry) => name.test(entry.name.trim()))
    .filter(
      ({ location }) =>
        !location || context.deps.exists(win32.join(location.trim(), spec.place.program)),
    )
    .sort((a, b) => newestFirst(a.version ?? '', b.version ?? ''))[0];
  if (!found) return { status: 'missing' };
  const version = found.version?.trim();
  const place = found.location?.trim();
  return {
    status: 'version-mismatch',
    ...(version ? { foundVersion: version } : {}),
    message: `다른 곳에 설치된 Blender${version ? ` ${version}` : ''}${place ? `(${place})` : ''}을(를) 찾았어요.`,
  };
}

/**
 * Only the known install folders and only `blender.exe --version`, which prints and exits before
 * any window exists. The file's own version resource would not need a run, but it says only `5.2`
 * (measured). Whatever version is there stays (#26), unless it is too old for the add-on.
 */
async function checkBlender(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'blender' }>,
): Promise<Outcome> {
  const found = findBlender(spec.place, context.deps, context.path);
  if (!found) return blenderElsewhere(context, spec);
  const result = await context.run(
    commandOf(context, found.program, ['--version'], context.deps.timeouts.commandMs),
  );
  const seriesOnly = { foundVersion: found.series };
  if (result.timedOut) return { status: 'timeout', message: STUCK, ...seriesOnly };
  const foundVersion =
    result.code === 0 ? firstGroup(spec.versionPattern, result.stdout) : undefined;
  if (!foundVersion)
    return { status: 'error', message: 'Blender 버전을 읽지 못했어요.', ...seriesOnly };
  return {
    status: isOlderVersion(foundVersion, spec.minimumVersion) ? 'version-mismatch' : 'installed',
    foundVersion,
  };
}

/**
 * ZWCAD from the registry snapshot alone (SPEC 3.3): it is never started. The release that COM starts
 * is the one the connection reaches, so it counts before a newer one without COM.
 */
function checkZwcad(
  { deps, snapshot }: Context,
  spec: Extract<CheckSpec, { kind: 'zwcad' }>,
): Outcome {
  if (!snapshot?.zwcadInstalls)
    return { status: 'error', message: 'ZWCAD가 있는지 확인하지 못했어요. 다시 확인해 보세요.' };
  const com = (snapshot.zwcadCom ?? '').toLowerCase();
  const installs = snapshot.zwcadInstalls
    .map((entry) => ({ ...entry, file: win32.join(entry.location.trim(), spec.program) }))
    .filter(({ file }) => deps.exists(file))
    .sort((a, b) => newestFirst(a.version, b.version));
  if (!installs.length) return { status: 'missing' };
  const reached = installs.find(({ file }) => com.includes(file.toLowerCase()));
  if (!reached)
    return {
      status: 'version-mismatch',
      foundVersion: installs[0].version,
      message:
        '이 ZWCAD에는 AI가 연결할 길(COM)이 없어요. 전문가판(Professional)인지 확인해 주세요.',
    };
  const found = { status: 'installed' as const, foundVersion: reached.version };
  const saved = reached.backup.split(',').filter(Boolean);
  if (!saved.length)
    return {
      ...found,
      message:
        '저장할 때 백업(.bak)을 만드는지 읽지 못했어요. ZWCAD를 한 번 켰다 끈 뒤 다시 확인해 주세요.',
    };
  if (saved.includes('0'))
    return {
      ...found,
      message:
        '저장할 때 백업(.bak)을 만들지 않게 되어 있어요. ZWCAD 명령창에 ISAVEBAK을 입력하고 1로 바꿔 주세요.',
    };
  // Said although nothing is wrong, so the row stays open with how to connect a project (SPEC 3.2).
  return { ...found, message: '저장할 때 백업(.bak)을 만들어요.' };
}

function checkBlenderAddon(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'blender-addon' }>,
): Outcome {
  const path = blenderPaths(spec.place, context.deps, context.path);
  const addon = win32.join(path(spec.addonsFolder), `${spec.module}.py`);
  const present = context.deps.exists(addon);
  const text = context.deps.readFile(addon)?.toString('utf8') ?? '';
  const older = present && isOlderAddon(text, spec);
  const prefs = context.deps.readFile(path(spec.userPrefs));
  const listed = prefs && blendListsModule(prefs, spec.module);
  const parts: CheckPart[] = [
    { id: 'file', label: '애드온 파일', ok: present },
    { id: 'enabled', label: 'Blender에서 켜짐', ok: listed === true },
    ...(older ? [{ id: 'current', label: '새 판', ok: false }] : []),
  ];
  // Only a file that exists but cannot be understood leaves the answer unknown.
  if (prefs && listed === undefined)
    return { status: 'error', parts, message: 'Blender 설정 파일을 읽지 못했어요.' };
  // An older one is ours to bring up to date, like the launcher: it installs with the item's button.
  return { status: present && listed === true && !older ? 'installed' : 'missing', parts };
}

/** The plan's rows as a few parts of the row, so thirty skills are one line (SPEC 3.11). */
function aiParts(rows: PlannedRow[], pending: ReadonlySet<string>): CheckPart[] {
  const kinds: [id: string, label: string, mine: (row: PlannedRow) => boolean][] = [
    ['rules:claude', '전체 규칙', (row) => row.id === 'rules:claude'],
    ['rules:codex', 'Codex CLI 규칙', (row) => row.id === 'rules:codex'],
    ['settings', 'Claude 설정', (row) => row.id === 'settings'],
    ['skills', '스킬', (row) => row.id.startsWith('skill:')],
    ['agents-skills', 'Codex CLI 스킬', (row) => row.id.startsWith('agents-skill')],
    ['paseo', 'Paseo 설정', (row) => row.id === 'paseo'],
  ];
  return kinds.flatMap(([id, label, mine]) => {
    // A part whose program is missing is not this PC's to do.
    const own = rows.filter((row) => mine(row) && row.action !== 'skip');
    if (!own.length) return [];
    const left = own.filter((row) => pending.has(row.id)).length;
    const count = own.length > 1 ? ` ${own.length}개${left ? ` 중 ${left}개 남음` : ''}` : '';
    return [{ id, label: label + count, ok: !left }];
  });
}

/**
 * SPEC 3.11: installed when no row of the plan is left to write: each is 같음 or 건너뜀. The
 * message says what a press of 설치 would do, the files it would back up and replace first. Reads only;
 * Paseo's config through Paseo's own CLI.
 */
async function checkAiSettings(context: Context): Promise<Outcome> {
  const { deps } = context;
  const prefs = readPrefs(deps);
  const reader = await aiReader(deps, (request) =>
    context.run({
      timeoutMs: deps.timeouts.commandMs,
      ...request,
      env: { ...context.childEnv, ...request.env },
    }),
  );
  const rows = planAiSettings(loadAiContent(), reader, prefs, paseoHome(deps));
  const pending = new Set(pendingRows(rows).map((row) => row.id));
  const message = planSummary(rows);
  const detail = planDetail(rows);
  return {
    status: pending.size ? 'missing' : 'installed',
    ...(message ? { message } : {}),
    ...(detail ? { detail } : {}),
    parts: aiParts(rows, pending),
  };
}

function checkRhinoSettings(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'rhino-settings' }>,
): Outcome {
  const settings = context.deps.readFile(context.path(spec.settingsFile))?.toString('utf8') ?? '';
  const parts: CheckPart[] = [
    {
      id: 'read-only-warning',
      label: '읽기 전용 경고',
      ok: readOnlyWarningOn(settings),
    },
    {
      id: 'startup-command',
      label: 'Rhino 켤 때 연결 시작',
      ok: hasStartupCommand(settings, spec.startupCommand),
    },
    {
      id: 'tray-close',
      label: 'Rhino 켤 때 저장을 막는 아이콘 닫기',
      ok: hasStartupCommand(settings, spec.trayCloseCommand, spec.startupCommand),
    },
    ...spec.roleNotes
      .filter((note) => context.deps.executable(note.provider))
      .map((note) => {
        const text = context.deps.readFile(context.path(note.file))?.toString('utf8') ?? '';
        return {
          id: note.id,
          label: `${note.name} 도구 안내`,
          ok: hasRoleNote(text, spec.roleNoteStart, spec.roleNoteEnd),
        };
      }),
  ];
  return { status: parts.every((part) => part.ok) ? 'installed' : 'missing', parts };
}

function checkOne(context: Context, item: SetupItem): Outcome | Promise<Outcome> {
  const { check } = item;
  switch (check.kind) {
    case 'command':
      return checkCommand(context, check, item.pinnedVersion);
    case 'cli':
      return checkCli(context, check);
    case 'environment':
      return checkEnvironment(context, check);
    case 'pip':
      return checkPip(context, check);
    case 'python-packages':
      return checkPythonPackages(context, check);
    case 'shell-path':
      return checkShellPath(context, check);
    case 'file': {
      const paths = [check.path, ...(check.orPaths ?? [])];
      const found = paths.some((path) => context.deps.exists(context.path(path)));
      return { status: found ? 'installed' : 'missing' };
    }
    case 'paseo-settings': {
      const file = context.deps.readFile(context.path(check.file));
      const on = keepRunningState(file?.toString('utf8')) === 'on';
      return { status: on ? 'installed' : 'missing' };
    }
    case 'versioned-folder':
      return checkVersionedFolder(context, check);
    case 'shared-mcp':
      return checkSharedMcp(context);
    case 'blender':
      return checkBlender(context, check);
    case 'zwcad':
      return checkZwcad(context, check);
    case 'blender-addon':
      return checkBlenderAddon(context, check);
    case 'blender-startup': {
      const path = blenderPaths(check.place, context.deps, context.path);
      const file = context.deps.readFile(path(check.file));
      const ok = file !== undefined && hasBlenderStartupScript(file.toString('utf8'), check.module);
      return { status: ok ? 'installed' : 'missing' };
    }
    case 'ai-settings':
      return checkAiSettings(context);
    case 'launcher': {
      // Any other text, an older launcher among it, is written again (SPEC 3.3).
      const file = context.deps.readFile(context.path(check.file));
      const ok =
        file !== undefined &&
        file.toString('utf8').replace(/\r\n/g, '\n') === rhinomcpLauncher().replace(/\r\n/g, '\n');
      return { status: ok ? 'installed' : 'missing' };
    }
    case 'rhino-settings':
      return checkRhinoSettings(context, check);
  }
}

/** At most `limit` commands at once; the rest wait for a slot. */
function limited(run: CommandRunner, limit: number): CommandRunner {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (request) => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await run(request);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Run every check: items whose dependency must answer first wait for it, the rest run at once. */
export async function runChecks(
  deps: CheckDeps,
  items: SetupItem[] = catalogFor(deps.platform).items,
  { requireCommand = false }: { requireCommand?: boolean } = {},
): Promise<CheckReport> {
  const startedAt = new Date().toISOString();
  const report = (
    pathSource: CheckReport['pathSource'],
    results: CheckResult[],
    supported = true,
  ): CheckReport => ({
    platform: deps.platform,
    supported,
    startedAt,
    finishedAt: new Date().toISOString(),
    pathSource,
    results,
  });
  if (deps.platform !== 'win32' && deps.platform !== 'darwin')
    return report(
      'none',
      items.map((item) => ({
        id: item.id,
        status: 'unsupported',
        pinnedVersion: item.pinnedVersion,
      })),
      false,
    );

  // Windows reads the registry (SPEC 3.5); macOS adds its install folders in memory (SPEC 3.12).
  const { snapshot, refreshed } = await refreshEnginePath(deps);
  const context: Context = {
    deps,
    snapshot,
    run: limited(deps.run, deps.concurrency),
    // Whatever else the engine's environment holds, API keys and account folders stay out of it.
    childEnv: codexEnvironment(subscriptionEnvironment(deps.env as NodeJS.ProcessEnv)),
    path: (template) => expandPath(template, deps.env, deps.home, snapshot?.documents ?? undefined),
    requireCommand,
  };
  const byId = new Map(items.map((item) => [item.id, item]));
  const started = new Map<string, Promise<CheckResult>>();
  const start = (item: SetupItem): Promise<CheckResult> => {
    const known = started.get(item.id);
    if (known) return known;
    const promise = (async (): Promise<CheckResult> => {
      const dependencies = await Promise.all(
        item.dependsOn.flatMap((id) => {
          const dependency = byId.get(id);
          return dependency ? [start(dependency)] : [];
        }),
      );
      const waitingFor = dependencies.filter((d) => d.status === 'missing').map((d) => d.id);
      const base = {
        id: item.id,
        pinnedVersion: item.pinnedVersion,
        ...(waitingFor.length ? { waitingFor } : {}),
      };
      // These need the dependency to run at all, so a known absence saves starting anything.
      const packages =
        item.check.kind === 'pip' || item.check.kind === 'python-packages'
          ? item.check.packages
          : undefined;
      if (packages && waitingFor.includes('python'))
        return { ...base, status: 'missing', missingPackages: packages };
      try {
        return { ...base, ...(await checkOne(context, item)) };
      } catch {
        return { ...base, status: 'error', message: '확인하지 못했어요. 다시 확인해 보세요.' };
      }
    })();
    started.set(item.id, promise);
    return promise;
  };
  const results = await Promise.all(items.map(start));
  return report(deps.platform !== 'win32' ? 'none' : refreshed ? 'registry' : 'inherited', results);
}
