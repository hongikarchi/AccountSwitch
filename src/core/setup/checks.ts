import { z } from 'zod';
import { controlInstalled } from './window-control.ts';
import { posix, win32 } from 'node:path';
import type { CommandRequest, CommandResult, CommandRunner } from '../system/command-types.ts';
import { locateProgram, pathHasFolder, type WindowsSnapshot } from '../system/environment.ts';
import type { CheckDeps } from './check-deps.ts';
import { findBlender } from './blender-place.ts';
import { stuckClaudeUpdate, stuckMessage } from './claude-update.ts';
import { aiReader, paseoHome, readPrefs } from './ai-settings-pc.ts';
import { loadAiContent } from './ai-content.ts';
import { pendingRows, planAiSettings, type PlannedRow } from './ai-settings.ts';
import { planDetail, planSummary } from './ai-settings-text.ts';
import { planExecutionPolicy, POLICY_BLOCKED } from './execution-policy.ts';
import { readOnlyWarningOn } from './rhino-xml.ts';
import { checkRetiredMcp } from './retired-mcp.ts';
import { keepRunningState } from './paseo-desktop.ts';
import {
  codexCleanUp,
  leaningMessage,
  programNames,
  sharedClaudeServers,
  type LeaningProject,
} from './shared-mcp.ts';
import { onTerminalPath, profileFile } from './shell-profile.ts';
import type { CheckPart, CheckResult, CheckSpec, SetupItem } from './types.ts';
import { isOlderVersion, newestFirst } from './versions.ts';

// The checks of SPEC 3.3; run-checks.ts runs them. Strictly read only: they look at files and run
// version commands. They never install, never write the registry or a setting, and never read
// credentials.

/** Whether a found version satisfies a pin: `latest`, `24.x`, `>=22`, or an exact version. */
export function versionMatches(pinned: string | null, found: string) {
  if (pinned === null || pinned === 'latest') return true;
  if (pinned.endsWith('.x')) return found.startsWith(pinned.slice(0, -1));
  if (pinned.startsWith('>=')) return !isOlderVersion(found, pinned.slice(2));
  return found === pinned;
}

/** Normalized as PyPI does: `Pillow`, `python_dotenv` and `python-dotenv` compare by this. */
const packageKey = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, '-');

export interface Context {
  deps: CheckDeps;
  snapshot?: WindowsSnapshot;
  /** A slot among the commands that may run at once. */
  run: CommandRunner;
  childEnv: NodeJS.ProcessEnv;
  /** One inventory per check pass, never reused after an install. */
  plugins?: Promise<CommandResult | undefined>;
  path: (template: string) => string;
  /** After an install: a file alone (`orFilesExist`) does not count (SPEC 3.4). */
  requireCommand: boolean;
}

type Outcome = Omit<CheckResult, 'id' | 'pinnedVersion'>;

const STUCK = '응답이 없어 확인하지 못했습니다. 다시 확인해 보세요.';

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
      return fallback ?? { status: 'error', message: '프로그램을 실행하지 못했습니다.' };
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
    return { status: 'error', message: 'Windows 설정을 읽지 못했습니다. 다시 확인해 보세요.' };
  const policy = planExecutionPolicy(snapshot.executionPolicy, spec.allowedPolicies);
  const parts: CheckPart[] = [
    { id: 'execution-policy', label: '스크립트 실행 허용', ok: policy === 'fine' },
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
    ...(policy === 'blocked-by-group' ? { message: POLICY_BLOCKED } : {}),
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
    return { status: 'error', message: 'Python을 실행하지 못했습니다. 다시 확인해 보세요.' };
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

const pluginList = z.array(z.object({ id: z.string(), scope: z.string(), enabled: z.boolean() }));

async function checkPlugin(context: Context, plugin: string): Promise<Outcome> {
  const { deps } = context;
  const program = deps.executable('claude-cli');
  if (!program) return { status: 'missing' };
  context.plugins ??= insideLock(deps, () =>
    context.run({
      ...commandOf(context, program, ['plugin', 'list', '--json'], deps.timeouts.commandMs),
      cwd: deps.home,
    }),
  );
  const result = await context.plugins;
  if (!result || result.timedOut) return { status: 'timeout', message: STUCK };
  if (result.code !== 0)
    return { status: 'error', message: 'Claude Code 설치 목록을 확인하지 못했습니다.' };
  const installed = pluginList
    .parse(JSON.parse(result.stdout))
    .find((entry) => entry.id === plugin && entry.scope === 'user');
  if (!installed) return { status: 'missing' };
  return installed.enabled ? { status: 'installed' } : { status: 'installed', message: '꺼짐' };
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
    if (!read)
      return { status: 'timeout', message: '계정 전환이 끝나지 않아 확인하지 못했습니다.' };
    const found = read.config ? sharedClaudeServers(read.config, path) : {};
    if (!found) return { status: 'error', message: 'Claude Code 설정 파일을 읽지 못했습니다.' };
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
    names.length && `${programNames(names)}의 이전 공통 연결을 지웁니다.`,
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
    return {
      status: 'error',
      message: 'Blender가 있는지 확인하지 못했습니다. 다시 확인해 보세요.',
    };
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
    message: `다른 곳에 설치된 Blender${version ? ` ${version}` : ''}${place ? `(${place})` : ''}을(를) 찾았습니다.`,
  };
}

/**
 * Only the known install folders and only `blender.exe --version`, which prints and exits before
 * any window exists. The file's own version resource would not need a run, but it says only `5.2`
 * (measured). Whatever version is there stays (#26), from 3.0 onward.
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
    return { status: 'error', message: 'Blender 버전을 읽지 못했습니다.', ...seriesOnly };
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
    return { status: 'error', message: 'ZWCAD가 있는지 확인하지 못했습니다. 다시 확인해 보세요.' };
  const com = (snapshot.zwcadCom ?? '').toLowerCase();
  const installs = snapshot.zwcadInstalls
    .map((entry) => ({ ...entry, file: win32.join(entry.location.trim(), spec.program) }))
    .filter(({ file }) => deps.exists(file))
    .sort((a, b) => newestFirst(a.version, b.version));
  if (!installs.length) return { status: 'missing' };
  const reached = installs.find(({ file }) => com.includes(file.toLowerCase())) ?? installs[0]!;
  const found = { status: 'installed' as const, foundVersion: reached.version };
  const saved = reached.backup.split(',').filter(Boolean);
  if (!saved.length)
    return {
      ...found,
      message:
        '저장할 때 백업(.bak)을 만드는지 읽지 못했습니다. ZWCAD를 한 번 켰다 끈 뒤 다시 확인하세요.',
    };
  if (saved.includes('0'))
    return {
      ...found,
      message:
        '저장할 때 백업(.bak)을 만들지 않게 되어 있습니다. ZWCAD 명령창에 ISAVEBAK을 입력하고 1로 바꾸세요.',
    };
  // Said although nothing is wrong, so the row stays open with the backup status (SPEC 3.2).
  return { ...found, message: '저장할 때 백업(.bak) 켜짐' };
}

/** The plan's rows as a few parts of the row, so thirty skills are one line (SPEC 3.11). */
function aiParts(rows: PlannedRow[], pending: ReadonlySet<string>): CheckPart[] {
  const kinds: [id: string, label: string, mine: (row: PlannedRow) => boolean][] = [
    ['rules:claude', '전체 규칙', (row) => row.id === 'rules:claude'],
    ['rules:codex', 'Codex CLI 규칙', (row) => row.id === 'rules:codex'],
    ['settings', 'Claude 설정', (row) => row.id === 'settings'],
    ['skills', '스킬', (row) => row.id.startsWith('skill:')],
    ['agents-skills', 'Codex CLI 스킬', (row) => row.id.startsWith('agents-skill')],
    ['paseo', 'Paseo 설정', (row) => row.part === 'paseo'],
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
  const file = context.path(spec.settingsFile);
  const settings = context.deps.readFile(file)?.toString('utf8');
  const parts: CheckPart[] = [
    {
      id: 'read-only-warning',
      label: '읽기 전용 경고',
      ok: settings === undefined ? !context.deps.exists(file) : readOnlyWarningOn(settings),
    },
  ];
  return { status: parts.every((part) => part.ok) ? 'installed' : 'missing', parts };
}

/** The app stays installed even when its version cannot be read. */
export function appVersion(
  file: string,
  version: Extract<CheckSpec, { kind: 'file' }>['version'],
  read: CheckDeps['readFile'],
) {
  if (!version) return undefined;
  if (version === 'velopack') {
    const xml = read(win32.join(win32.dirname(file), 'sq.version'))?.toString('utf8');
    return xml?.match(/<version>\s*([^<\s]+)\s*<\/version>/)?.[1];
  }
  const plist = read(posix.join(file, 'Contents/Info.plist'))?.toString('utf8');
  if (
    plist?.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/)?.[1] !==
    version.bundleId
  )
    return undefined;
  return plist?.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
}

export function checkOne(context: Context, item: SetupItem): Outcome | Promise<Outcome> {
  const { check } = item;
  switch (check.kind) {
    case 'command':
      return checkCommand(context, check, item.pinnedVersion);
    case 'cli':
      return checkCli(context, check);
    case 'claude-plugin':
      return checkPlugin(context, check.plugin);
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
      const found = paths.map(context.path).find(context.deps.exists);
      if (!found) return { status: 'missing' };
      const foundVersion = appVersion(found, check.version, context.deps.readFile);
      return { status: 'installed', ...(foundVersion ? { foundVersion } : {}) };
    }
    case 'paseo-settings': {
      const file = context.deps.readFile(context.path(check.file));
      const on = keepRunningState(file?.toString('utf8')) === 'on';
      return { status: on ? 'installed' : 'missing' };
    }
    case 'retired-mcp':
      return checkRetiredMcp(context.deps, context.path);
    case 'shared-mcp':
      return checkSharedMcp(context);
    case 'blender':
      return checkBlender(context, check);
    case 'window-control':
      return {
        status: controlInstalled(check.host, context.deps, context.path, context.snapshot)
          ? 'installed'
          : 'missing',
      };
    case 'zwcad':
      return checkZwcad(context, check);
    case 'ai-settings':
      return checkAiSettings(context);
    case 'rhino-settings':
      return checkRhinoSettings(context, check);
  }
}
