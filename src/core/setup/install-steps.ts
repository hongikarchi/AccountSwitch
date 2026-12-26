import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { installControl } from './window-control.ts';
import { join, posix, win32 } from 'node:path';
import { appVersion } from './checks.ts';
import { stuckClaudeUpdate } from './claude-update.ts';
import type { CommandResult } from '../system/command-types.ts';
import { findProgram, powershellPath } from '../system/environment.ts';
import { applyAiSettingsStep } from './install-ai-settings.ts';
import {
  applyShellPath,
  installMacApp,
  installSignedMacApp,
  openDeveloperTools,
  runShellScript,
  runUvPip,
  runUvPython,
  unpackLatest,
} from './install-mac.ts';
import { MAC_FOLDERS, NODE_FOLDERS } from '../system/program-places.ts';
import {
  CANCELLED_MESSAGE,
  cleanUp,
  isRunningHere,
  judge,
  REBOOT_NOTE,
  REBOOT_RETRY,
  REBOOT_SOON,
  StepStop,
  verifyInstaller,
  type StepContext,
  type StepFailure,
  type StepResult,
} from './install-context.ts';
import { downloadsFolder, fetchBytes, saveDownload } from './install-download.ts';
import { applyPaseoSettings } from './install-paseo.ts';
import { applyRhinoSettings } from './install-rhino.ts';
import { applyEnvironment } from './install-windows.ts';
import { findLatest } from './install-latest.ts';
import { removeRetiredMcp } from './retired-mcp.ts';
import { removeSharedMcp } from './install-shared-mcp.ts';
import type { InstallStep } from './types.ts';
import { isNewer, plainVersion } from './updates.ts';

// One install step of the manifest. Commands go through the runner, with no shell, and a program by
// its full path whenever it can be known.

type WingetStop = NonNullable<StepResult['stop']> & { note?: string };

const WINGET_ALREADY: WingetStop = {
  status: 'failed',
  reason: 'WINGET_ALREADY_INSTALLED',
  message: '이미 설치되어 있다고 나오는데 여기서는 제대로 잡히지 않습니다. 로그를 확인해 보세요.',
};
const WINGET_POLICY: WingetStop = {
  status: 'needs-user',
  reason: 'WINGET_BLOCKED_BY_POLICY',
  message: '회사나 학교의 정책이 설치를 막고 있습니다. 관리자에게 문의하세요.',
};
const WINGET_IN_USE: WingetStop = {
  status: 'failed',
  reason: 'WINGET_APP_IN_USE',
  message: '설치할 프로그램이 지금 쓰이고 있습니다. 닫은 뒤 다시 시도해 보세요.',
};
const WINGET_REBOOT = (message: string, note?: string): WingetStop => ({
  status: 'needs-user',
  reason: 'WINGET_REBOOT_REQUIRED',
  message,
  ...(note ? { note } : {}),
});

/**
 * Exit codes of winget that end the item, because a fallback would bypass or collide with the reason
 * (SPEC 3.6). Anything else may still fall back. Values from winget's own list, read 2026-11-06:
 * https://github.com/microsoft/winget-cli/blob/master/doc/windows/package-manager/winget/returnCodes.md
 * The check after the step still comes first, so "already installed" ends in `done` when it is true.
 */
const WINGET_STOPS = new Map<number, WingetStop>([
  [0x8a15002b, WINGET_ALREADY], // UPDATE_NOT_APPLICABLE
  [0x8a15010d, WINGET_ALREADY], // INSTALL_ALREADY_INSTALLED
  [0x8a150061, WINGET_ALREADY], // PACKAGE_ALREADY_INSTALLED
  [
    0x8a15010e, // INSTALL_DOWNGRADE
    {
      status: 'needs-user',
      reason: 'WINGET_NEWER_INSTALLED',
      message: '이미 더 높은 버전이 있어서 그대로 뒀습니다.',
    },
  ],
  [0x8a15010f, WINGET_POLICY], // INSTALL_BLOCKED_BY_POLICY
  [0x8a15003a, WINGET_POLICY], // BLOCKED_BY_POLICY, winget itself turned off by group policy
  [
    0x8a150102, // INSTALL_INSTALL_IN_PROGRESS
    {
      status: 'failed',
      reason: 'WINGET_INSTALL_IN_PROGRESS',
      message: '다른 설치가 진행 중입니다. 끝난 뒤 다시 시도해 보세요.',
    },
  ],
  [0x8a150101, WINGET_IN_USE], // INSTALL_PACKAGE_IN_USE
  [0x8a150103, WINGET_IN_USE], // INSTALL_FILE_IN_USE
  [0x8a150111, WINGET_IN_USE], // INSTALL_PACKAGE_IN_USE_BY_APPLICATION
  [
    0x8a150105, // INSTALL_DISK_FULL
    {
      status: 'failed',
      reason: 'WINGET_DISK_FULL',
      message: '디스크 공간이 모자랍니다. 공간을 비운 뒤 다시 시도해 보세요.',
    },
  ],
  [0x8a150109, WINGET_REBOOT(REBOOT_RETRY, REBOOT_NOTE)], // INSTALL_REBOOT_REQUIRED_TO_FINISH
  [0x8a15010a, WINGET_REBOOT(REBOOT_RETRY)], // INSTALL_REBOOT_REQUIRED_FOR_INSTALL
  [0x8a15010b, WINGET_REBOOT(REBOOT_SOON, REBOOT_SOON)], // INSTALL_REBOOT_INITIATED
]);

function judgeWinget(result: CommandResult, declined: number[]): StepResult {
  const judged = judge(result, declined);
  const known = result.code === null ? undefined : WINGET_STOPS.get(result.code >>> 0);
  if (!known) return judged;
  const { note, ...stop } = known;
  return { ran: true, stop, ...(note ? { note } : {}) };
}

const RESTORE_FAILED: StepFailure = {
  reason: 'RESTORE_FAILED',
  message: '받아 둔 새 버전으로 고치지 못했습니다. 로그를 확인해 보세요.',
};

/**
 * SPEC 3.10: after an update stopped midway, put the build it was installing where claude.exe
 * belongs. Not stuck: nothing ran, and the install script comes next as always.
 */
async function runClaudeRestore(context: StepContext): Promise<StepResult> {
  const { check, files } = context.deps;
  const stuck = check.platform === 'win32' ? stuckClaudeUpdate(check.home, check) : undefined;
  if (!stuck) return { ran: false };
  const { log } = context;
  log.line(
    `claude: 업데이트가 중간에 멈췄습니다. 받아 둔 새 버전(${stuck.version})을 제자리에 넣습니다.`,
  );
  const copy = `${stuck.target}.restore-${randomUUID().slice(0, 8)}`;
  try {
    files.copy(stuck.build, copy);
    // Another updater or installer may have put one there meanwhile: that one stays.
    if (check.exists(stuck.target)) {
      cleanUp(files, log, copy);
      return { ran: true };
    }
    files.rename(copy, stuck.target);
  } catch (error) {
    log.line(`claude: 넣기 실패 (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    cleanUp(files, log, copy);
    return { ran: false, failure: RESTORE_FAILED };
  }
  const answer = await context.exec({ program: stuck.target, args: ['--version'] });
  if (answer.code !== 0) {
    cleanUp(files, log, stuck.target);
    return { ran: false, failure: RESTORE_FAILED };
  }
  // A running Claude Code holds its own .old file; that one cannot go and stays, logged.
  for (const leftover of stuck.leftovers) cleanUp(files, log, leftover);
  return { ran: true, note: `받아 둔 새 버전(${stuck.version})으로 고쳤습니다.` };
}

/** Save the install script through the host list, then run what was saved (SPEC 3.3). */
async function runScript(
  context: StepContext,
  step: Extract<InstallStep, { kind: 'powershell-script' }>,
) {
  const { check, fetch: fetcher, files, directory } = context.deps;
  const bytes = await fetchBytes(step.url, {
    fetcher,
    cancel: context.cancelSignal,
    timeoutMs: context.remainingMs(),
  });
  const file = join(downloadsFolder(directory), `${context.item.id}-install.ps1`);
  files.write(file, bytes);
  const run = async () =>
    judge(
      await context.exec(
        {
          program: powershellPath(check.env, check.home),
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            'iex (Get-Content -Raw -Encoding UTF8 -LiteralPath $env:ACCOUNTSWITCH_SCRIPT)',
          ],
          env: { ...context.childEnv(), ACCOUNTSWITCH_SCRIPT: file },
        },
        { label: `PowerShell: ${step.url}` },
      ),
    );
  try {
    return await (step.insideClaudeLock ? context.claudeLock(run) : run());
  } finally {
    cleanUp(files, context.log, file);
  }
}

type Installer = Omit<Extract<InstallStep, { kind: 'download-installer' }>, 'kind'>;

/** SPEC 3.3, latest installers: look up the newest release, then install it as a pinned one. */
async function runLatestInstaller(
  context: StepContext,
  step: Extract<InstallStep, { kind: 'download-latest' }>,
) {
  const { fetch: fetcher } = context.deps;
  const latest = await findLatest(
    step.source,
    (url) =>
      fetchBytes(url, { fetcher, cancel: context.cancelSignal, timeoutMs: context.remainingMs() }),
    step.sameMajor ? plainVersion(context.precheck.foundVersion)?.split('.')[0] : undefined,
  );
  context.log.line(`${context.item.id}: 최신 ${latest.version} (${latest.url})`);
  if (
    context.item.check.kind === 'file' &&
    context.precheck.status === 'installed' &&
    !isNewer(latest.version, context.precheck.foundVersion)
  )
    throw new StepStop('failed', 'LATEST_UNKNOWN', '배포 버전이 바뀌었습니다. 다시 확인하세요.');
  const { source: _source, sameMajor: _sameMajor, ...rest } = step;
  return runInstaller(context, { ...rest, url: latest.url, sha256: latest.sha256 });
}

async function runInstaller(context: StepContext, step: Installer) {
  const { fetch: fetcher, files, directory } = context.deps;
  const file = await saveDownload(step.url, directory, files, {
    fetcher,
    cancel: context.cancelSignal,
    timeoutMs: context.remainingMs(),
  });
  const fill = (value: string) => (value === '<file>' ? file : value);
  const program =
    step.program === 'msiexec'
      ? context.path('%SystemRoot%\\System32\\msiexec.exe')
      : fill(step.program);
  try {
    await context.beforeInstaller?.();
    await verifyInstaller(context, file, step.sha256);
    const { check } = context.item;
    if (check.kind === 'file' && check.version) {
      const path = context.path(check.path);
      const pc = context.deps.check;
      if (
        pc.exists(path) !== (context.precheck.status === 'installed') ||
        appVersion(path, check.version, pc.readFile) !== context.precheck.foundVersion
      )
        throw new StepStop(
          'needs-user',
          'APP_CHANGED',
          '설치 상태가 바뀌었습니다. 다시 확인하세요.',
        );
    }
    return judge(
      await context.exec({ program, args: step.args.map(fill) }),
      step.declinedExitCodes,
    );
  } finally {
    cleanUp(files, context.log, file);
  }
}

/**
 * `npm.cmd` with `shell: false` fails with EINVAL, so npm runs as what it is: `node npm-cli.js`, from
 * the Node that is on this PC now.
 */
async function runNpm(context: StepContext, step: Extract<InstallStep, { kind: 'npm-global' }>) {
  const { check } = context.deps;
  const windows = check.platform === 'win32';
  const node = findProgram(
    'node',
    (windows ? NODE_FOLDERS : MAC_FOLDERS).map(context.path),
    check.env,
    check.exists,
    check.platform,
  );
  // Windows keeps npm next to node.exe; elsewhere it is in `lib` beside the `bin` that holds node.
  const script =
    node &&
    (windows
      ? win32.join(win32.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : posix.join(posix.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  if (!node || !script || !check.exists(script))
    throw new StepStop('failed', 'NODE_MISSING', 'Node.js를 찾지 못했습니다. 먼저 설치하세요.');
  return judge(
    await context.exec({
      program: node,
      args: [
        script,
        'install',
        '-g',
        ...(step.prefix ? ['--prefix', context.path(step.prefix)] : []),
        step.package,
        '--no-audit',
        '--no-fund',
      ],
    }),
  );
}

async function runPip(context: StepContext, step: Extract<InstallStep, { kind: 'pip' }>) {
  const { check } = context.deps;
  const folders = context.item.check.kind === 'pip' ? context.item.check.knownFolders : [];
  const launcher = findProgram(step.launcher, folders.map(context.path), check.env, check.exists);
  if (!launcher)
    throw new StepStop('failed', 'PYTHON_MISSING', 'Python을 찾지 못했습니다. 먼저 설치하세요.');
  // Only what the check found missing, so nothing the user has gets upgraded.
  const packages = context.precheck.missingPackages?.length
    ? context.precheck.missingPackages
    : step.packages;
  return judge(
    await context.exec({
      program: launcher,
      args: [
        `-${step.python}`,
        '-m',
        'pip',
        '--disable-pip-version-check',
        '--no-input',
        'install',
        ...packages,
      ],
    }),
  );
}

/** uv replaces itself, which works while it runs; its install script does not (SPEC 3.13). */
async function runUvSelfUpdate(
  context: StepContext,
  step: Extract<InstallStep, { kind: 'uv-self-update' }>,
) {
  const { check } = context.deps;
  const program = findProgram('uv', step.folders.map(context.path), check.env, check.exists);
  if (!program) throw new StepStop('failed', 'UV_MISSING', 'uv를 찾지 못했습니다.');
  return judge(await context.exec({ program, args: ['self', 'update'] }));
}

const marketplaces = z.array(
  z.object({ name: z.string(), source: z.string(), repo: z.string().optional() }),
);

/** SPEC 3.7: Claude owns both the marketplace registration and the user install. */
async function installPlugin(
  context: StepContext,
  step: Extract<InstallStep, { kind: 'claude-plugin' }>,
): Promise<StepResult> {
  const { check } = context.deps;
  const program = check.executable('claude-cli');
  if (!program) throw new StepStop('failed', 'CLAUDE_MISSING', 'Claude Code를 먼저 설치하세요.');
  const run = async (...args: string[]) => {
    if (context.cancelSignal.aborted) throw new StepStop('failed', 'CANCELLED', CANCELLED_MESSAGE);
    // stdin is closed. Never pass --yes or --accept-command, even on retry.
    const result = await context.exec(
      { program, args: ['plugin', ...args, '--json'], cwd: check.home },
      { quiet: true },
    );
    if (result.code !== 0) {
      if (/shownCommand|--accept-command|--yes/.test(result.stdout + result.stderr))
        throw new StepStop(
          'needs-user',
          'PLUGIN_COMMAND',
          `Claude Code에서 /plugin을 열고 ${step.plugin}의 실행 명령을 확인한 뒤 직접 설치하세요.`,
        );
      throw new StepStop('failed', 'PLUGIN_FAILED', 'Claude Code에서 설치하지 못했습니다.');
    }
    return result.stdout;
  };
  return context.claudeLock(async () => {
    const list = await run('marketplace', 'list');
    let entries;
    try {
      entries = marketplaces.parse(JSON.parse(list));
    } catch {
      throw new StepStop('failed', 'PLUGIN_SOURCE', '설치 출처를 확인하지 못했습니다.');
    }
    const name = step.plugin.split('@')[1];
    const existing = entries.find((entry) => entry.name === name);
    if (!existing) await run('marketplace', 'add', step.repo, '--scope', 'user');
    else if (existing.source !== 'github' || existing.repo !== step.repo)
      throw new StepStop(
        'needs-user',
        'PLUGIN_SOURCE',
        `Claude Code에서 ${name}의 설치 출처를 확인하세요.`,
      );
    await run('install', step.plugin, '--scope', 'user');
    return { ran: true, note: step.note };
  });
}

export async function executeStep(context: StepContext, step: InstallStep): Promise<StepResult> {
  switch (step.kind) {
    case 'claude-plugin':
      return installPlugin(context, step);
    case 'winget': {
      const result = await context.exec({
        program: context.path(step.program),
        args: step.args,
      });
      return judgeWinget(result, step.declinedExitCodes);
    }
    case 'powershell-script':
      return runScript(context, step);
    case 'claude-restore':
      return runClaudeRestore(context);
    case 'download-installer':
      return runInstaller(context, step);
    case 'download-latest':
      return runLatestInstaller(context, step);
    case 'npm-global':
      return runNpm(context, step);
    case 'developer-tools':
      return openDeveloperTools(context, step);
    case 'shell-script':
      return runShellScript(context, step);
    case 'unpack-latest':
      return unpackLatest(context, step);
    case 'mac-app':
      return installMacApp(context, step);
    case 'mac-signed-app':
      return installSignedMacApp(context, step);
    case 'stop-if-running': {
      const checkClosed = async () => {
        const running = await isRunningHere(context, step.image);
        if (running) throw new StepStop('needs-user', 'APP_RUNNING', step.message);
        if (running === undefined && context.item.update)
          throw new StepStop(
            'needs-user',
            'IN_USE_UNKNOWN',
            '실행 중인지 확인하지 못해 설치하지 않았습니다. 다시 시도하세요.',
          );
      };
      await checkClosed();
      if (context.item.update) context.beforeInstaller = checkClosed;
      return { ran: false };
    }
    case 'uv-python':
      return runUvPython(context, step);
    case 'uv-self-update':
      return runUvSelfUpdate(context, step);
    case 'uv-pip':
      return runUvPip(context, step);
    case 'shell-path':
      return applyShellPath(context, step);
    case 'pip':
      return runPip(context, step);
    case 'remove-retired-mcp':
      return removeRetiredMcp(context);
    case 'window-control':
      return installControl(context);
    case 'remove-shared-mcp':
      return removeSharedMcp(context);
    case 'environment':
      return applyEnvironment(context, step);
    case 'ai-settings':
      return applyAiSettingsStep(context);
    case 'rhino-settings':
      return applyRhinoSettings(context);
    case 'paseo-settings':
      return applyPaseoSettings(context);
    case 'manual':
      throw new StepStop('needs-user', 'MANUAL', step.message);
  }
}
