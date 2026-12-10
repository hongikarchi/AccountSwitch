import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { codexEnvironment, executable, subscriptionEnvironment } from '../cli.ts';
import {
  runCommand,
  type CommandRequest,
  type CommandResult,
  type CommandRunner,
} from './commands.ts';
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
import { hasBlenderStartupScript } from './blender-startup.ts';
import { stuckClaudeUpdate, stuckMessage } from './claude-update.ts';
import { aiReader, paseoHome, readPrefs } from './ai-settings-pc.ts';
import { loadAiContent } from './ai-content.ts';
import { pendingRows, planAiSettings, rowLabel } from './ai-settings.ts';
import { catalogFor } from './manifest.ts';
import { hasStartupCommand, readOnlyWarningOn } from './rhino-xml.ts';
import { runsLauncher, rhinomcpLauncher } from './rhinomcp-launcher.ts';
import { keepRunningState } from './paseo-desktop.ts';
import { hasRoleNote } from './role-note.ts';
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
  executable: (provider: 'claude-cli' | 'codex-cli') => string | undefined;
  /** `DefaultLogin.exclusive('claude-cli', task)`: one at a time with account switches. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** How many commands may run at once. */
  concurrency: number;
  timeouts: { commandMs: number; pipMs: number; mcpLockWaitMs: number };
}

export const DEFAULT_TIMEOUTS: CheckDeps['timeouts'] = {
  commandMs: 15000,
  pipMs: 30000,
  mcpLockWaitMs: 60000,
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
    listFolders: (path) => entriesOf(path, true),
    listFiles,
    readFile: (path) => {
      try {
        return readFileSync(path);
      } catch {
        return undefined;
      }
    },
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
export function newestVersionFolder(listFolders: (path: string) => string[], root: string) {
  return listFolders(root)
    .filter((name) => /^\d/.test(name))
    .sort(newestFirst)[0];
}

/**
 * One server of `mcpServers` in ~/.claude.json, whole, secrets included. Only for putting it back
 * after a failed re-registration (SPEC 3.7): it stays in memory and is never logged. Undefined: not
 * registered. Null: the file cannot be understood.
 */
export function rawUserMcpServer(config: Buffer, name: string): object | null | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(config.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const servers = (parsed as { mcpServers?: unknown }).mcpServers;
  if (!servers || typeof servers !== 'object' || !Object.hasOwn(servers, name)) return undefined;
  const server = (servers as Record<string, unknown>)[name];
  return server && typeof server === 'object' ? server : undefined;
}

/**
 * A user-scope server in ~/.claude.json, where `claude mcp add -s user` puts it. Only what the checks
 * need: `env` and `headers` may hold secrets and are dropped here. Undefined: not registered. Null:
 * the file cannot be understood. `claude mcp get` would tell the same, but it starts the server.
 */
export function userMcpServer(config: Buffer, name: string) {
  const server = rawUserMcpServer(config, name);
  if (!server) return server;
  const { command, args, url } = server as { command?: unknown; args?: unknown; url?: unknown };
  return {
    /** The command line of a stdio server. */
    command: [command, ...(Array.isArray(args) ? args : [])]
      .filter((part) => typeof part === 'string')
      .join(' '),
    url: typeof url === 'string' ? url.trim() : undefined,
  };
}

/**
 * One `[mcp_servers.<name>]` of Codex's config.toml, where `codex mcp add` puts it (SPEC 3.7). Only
 * what the checks need: its `env` table is another section and is never looked at. Undefined: not
 * registered. Not a whole TOML reader; a server written some other way counts as not registered, and
 * adding it then replaces it.
 */
export function codexMcpServer(config: Buffer, name: string) {
  const lines = config
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const table = (line: string) =>
    /^\s*\[(.+)\]\s*(?:#.*)?$/.exec(line)?.[1]?.replace(/["'\s]/g, '');
  const start = lines.findIndex((line) => table(line) === `mcp_servers.${name}`);
  if (start < 0) return undefined;
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => table(line) !== undefined);
  const body = (end < 0 ? after : after.slice(0, end)).join('\n');
  const text = (key: string) =>
    new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'm')
      .exec(body)
      ?.slice(1)
      .find(Boolean);
  const args = /^\s*args\s*=\s*\[([^\]]*)\]/m.exec(body)?.[1] ?? '';
  return {
    /** The command line of a stdio server. */
    command: [
      text('command'),
      ...[...args.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]),
    ]
      .filter(Boolean)
      .join(' '),
    url: text('url')?.trim(),
  };
}

/** Whether the registered command runs this package, and its `name@version`. */
export function findPackage(command: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `(?:^|[\\s\\\\/"'])${escaped}(?:@([^\\s"']+)|\\.exe)?(?=$|[\\s"'])`,
    'i',
  ).exec(command);
  return match ? { version: match[1] } : undefined;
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

async function checkMcp(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'mcp' }>,
): Promise<Outcome> {
  if (spec.client === 'codex') {
    if (!context.deps.executable('codex-cli')) return { status: 'missing' };
    const config = context.deps.readFile(
      pathsOf(context.deps).join(context.deps.home, '.codex', 'config.toml'),
    );
    const server = config && codexMcpServer(config, spec.name);
    return server ? mcpOutcome(context, spec, server) : { status: 'missing' };
  }
  if (!context.deps.executable('claude-cli')) return { status: 'missing' };
  // Inside the lock so the read never meets an account switch rewriting the file (SPEC 3.7).
  const read = await insideLock(context.deps, async () => ({
    config: context.deps.readFile(pathsOf(context.deps).join(context.deps.home, '.claude.json')),
  }));
  if (!read) return { status: 'timeout', message: '계정 전환이 끝나지 않아 확인하지 못했어요.' };
  if (!read.config) return { status: 'missing' };
  const server = userMcpServer(read.config, spec.name);
  if (server === null)
    return { status: 'error', message: 'Claude Code 설정 파일을 읽지 못했어요.' };
  if (!server) return { status: 'missing' };
  return mcpOutcome(context, spec, server);
}

export const PLUGIN_SIGN_IN_UNKNOWN =
  '설치되어 있어요. 로그인했는지는 여기서 알 수 없어요. Claude Code에서 /mcp 로 확인하세요.';
export const PLUGIN_OFF = '설치되어 있지만 꺼져 있어요. Claude Code에서 /plugin 으로 켜 주세요.';

/** JSON of a file under ~/.claude. Undefined: no file. Null: it cannot be understood. */
function claudeJson(context: Context, ...parts: string[]) {
  const file = context.deps.readFile(
    pathsOf(context.deps).join(context.deps.home, '.claude', ...parts),
  );
  if (!file) return undefined;
  try {
    const parsed: unknown = JSON.parse(file.toString('utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * SPEC 3.3, Slack: the plugin is there for the user, and not turned off. Two files Claude Code
 * writes and an account switch never touches, so no lock. Neither holds a credential.
 */
function checkClaudePlugin(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'claude-plugin' }>,
): Outcome {
  if (!context.deps.executable('claude-cli')) return { status: 'missing' };
  const installed = claudeJson(context, 'plugins', 'installed_plugins.json');
  if (installed === null)
    return { status: 'error', message: 'Claude Code의 플러그인 목록을 읽지 못했어요.' };
  const plugins = installed?.plugins;
  const records =
    plugins && typeof plugins === 'object' ? (plugins as Record<string, unknown>) : {};
  const forUser = (id: string) => {
    const entries = Object.hasOwn(records, id) ? records[id] : undefined;
    return (
      Array.isArray(entries) &&
      entries.some((entry) => (entry as { scope?: unknown } | null)?.scope === 'user')
    );
  };
  const id = [spec.id, ...(spec.orIds ?? [])].find(forUser);
  if (!id) return { status: 'missing' };
  const enabled = claudeJson(context, 'settings.json')?.enabledPlugins;
  const off =
    !!enabled &&
    typeof enabled === 'object' &&
    Object.hasOwn(enabled, id) &&
    (enabled as Record<string, unknown>)[id] === false;
  return off
    ? { status: 'version-mismatch', message: PLUGIN_OFF }
    : { status: 'installed', message: PLUGIN_SIGN_IN_UNKNOWN };
}

/** What a registered server is, against what the catalog expects of it. */
function mcpOutcome(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'mcp' }>,
  server: { command: string; url?: string | undefined },
): Outcome {
  if (spec.url && server.url !== spec.url)
    return { status: 'version-mismatch', message: '다른 주소로 등록되어 있어요.' };
  // SPEC 3.3: the server follows the plugin through the launcher; a fixed version falls behind.
  if (spec.launcher)
    return runsLauncher(server.command, context.path(spec.launcher))
      ? { status: 'installed' }
      : {
          status: 'version-mismatch',
          message: 'Rhino 플러그인 버전을 저절로 따라가도록 다시 등록해야 해요.',
        };
  if (spec.package) {
    const found = findPackage(server.command, spec.package);
    if (!found) return { status: 'version-mismatch', message: '다른 방식으로 등록되어 있어요.' };
    if (!found.version)
      return { status: 'version-mismatch', message: '버전을 고정하지 않고 등록되어 있어요.' };
    if (spec.version && found.version !== spec.version)
      return { status: 'version-mismatch', foundVersion: found.version };
    const words = server.command.split(/\s+/);
    const lacking = (spec.with ?? []).some(
      (extra) => !words.some((word, index) => word === extra && words[index - 1] === '--with'),
    );
    if (lacking)
      return {
        status: 'version-mismatch',
        foundVersion: found.version,
        message: '예전 방식으로 등록되어 있어서 연결되지 않아요. 다시 등록해 주세요.',
      };
    return { status: 'installed', foundVersion: found.version };
  }
  return { status: 'installed' };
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
      ({ location }) => !location || context.deps.exists(win32.join(location.trim(), spec.program)),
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
 * (measured), and the pin is 5.2.3.
 */
async function checkBlender(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'blender' }>,
  pinned: string | null,
): Promise<Outcome> {
  const root = context.path(spec.root);
  const pattern = new RegExp(spec.folderPattern);
  const folders = context.deps
    .listFolders(root)
    .filter((name) => pattern.test(name))
    .filter((name) => context.deps.exists(win32.join(root, name, spec.program)))
    .sort((a, b) =>
      a === spec.preferredFolder ? -1 : b === spec.preferredFolder ? 1 : newestFirst(a, b),
    );
  if (!folders.length) return blenderElsewhere(context, spec);
  const folder = folders[0];
  const series = /\d+\.\d+/.exec(folder)?.[0];
  const result = await context.run(
    commandOf(
      context,
      win32.join(root, folder, spec.program),
      ['--version'],
      context.deps.timeouts.commandMs,
    ),
  );
  const seriesOnly = series ? { foundVersion: series } : {};
  if (result.timedOut) return { status: 'timeout', message: STUCK, ...seriesOnly };
  const foundVersion =
    result.code === 0 ? firstGroup(spec.versionPattern, result.stdout) : undefined;
  if (!foundVersion)
    return { status: 'error', message: 'Blender 버전을 읽지 못했어요.', ...seriesOnly };
  return {
    status: versionMatches(pinned, foundVersion) ? 'installed' : 'version-mismatch',
    foundVersion,
  };
}

function checkBlenderAddon(
  context: Context,
  spec: Extract<CheckSpec, { kind: 'blender-addon' }>,
): Outcome {
  const present = context.deps.exists(
    win32.join(context.path(spec.addonsFolder), `${spec.module}.py`),
  );
  const prefs = context.deps.readFile(context.path(spec.userPrefs));
  const listed = prefs && blendListsModule(prefs, spec.module);
  const parts: CheckPart[] = [
    { id: 'file', label: '애드온 파일', ok: present },
    { id: 'enabled', label: 'Blender에서 켜짐', ok: listed === true },
  ];
  // Only a file that exists but cannot be understood leaves the answer unknown.
  if (prefs && listed === undefined)
    return { status: 'error', parts, message: 'Blender 설정 파일을 읽지 못했어요.' };
  return { status: present && listed === true ? 'installed' : 'missing', parts };
}

/**
 * SPEC 3.11: installed when every row of the plan, with the saved mode, is 같음,
 * 건너뜀 or 내 것 유지, or switched to 내 것 유지 by the user. Reads only; Paseo's config through
 * Paseo's own CLI.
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
  const pending = new Set(pendingRows(rows, prefs.keep).map((row) => row.id));
  const parts: CheckPart[] = rows.map((row) => ({
    id: row.id,
    label: rowLabel(row),
    ok: !pending.has(row.id),
  }));
  return { status: pending.size ? 'missing' : 'installed', parts };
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
    case 'mcp':
      return checkMcp(context, check);
    case 'claude-plugin':
      return checkClaudePlugin(context, check);
    case 'blender':
      return checkBlender(context, check, item.pinnedVersion);
    case 'blender-addon':
      return checkBlenderAddon(context, check);
    case 'blender-startup': {
      const file = context.deps.readFile(context.path(check.file));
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
      const needs = packages
        ? 'python'
        : item.check.kind === 'mcp'
          ? item.check.client === 'codex'
            ? 'codex'
            : 'claude'
          : item.check.kind === 'claude-plugin'
            ? 'claude'
            : '';
      if (needs && waitingFor.includes(needs))
        return {
          ...base,
          status: 'missing',
          ...(packages ? { missingPackages: packages } : {}),
        };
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
