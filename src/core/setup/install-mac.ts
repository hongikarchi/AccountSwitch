import { randomUUID } from 'node:crypto';
import { join, posix } from 'node:path';
import { appVersion } from './checks.ts';
import { isNewer } from './updates.ts';
import { findProgram, programInFolder } from './environment.ts';
import { cleanUp, StepStop } from './install-deps.ts';
import { downloadsFolder, fetchBytes, saveDownload } from './install-download.ts';
import { findLatest } from './install-latest.ts';
import { findSigned } from './install-signed.ts';
import { applyMarkedBlock, readForEdit, writeWithBackup } from './install-rhino.ts';
import { judge, verifyInstaller, type StepContext, type StepResult } from './install-steps.ts';
import { ensureItemOnPath, isProgramRunning } from './install-windows.ts';
import {
  onTerminalPath,
  PROFILE_END,
  PROFILE_START,
  profileFile,
  profileFolders,
  profileLine,
} from './shell-profile.ts';
import type { InstallStep, SetupItem } from './types.ts';

// The install steps of macOS (SPEC 3.12): straight from each publisher, into the user's own folders,
// with no password. Every command is one of macOS itself, by its full path, through the runner.

type Step<Kind extends InstallStep['kind']> = Extract<InstallStep, { kind: Kind }>;

const TAR = '/usr/bin/tar';
const HDIUTIL = '/usr/bin/hdiutil';
const DITTO = '/usr/bin/ditto';
const PGREP = '/usr/bin/pgrep';
const CODESIGN = '/usr/bin/codesign';
const DETACH_TIMEOUT_MS = 30 * 1000;

const UNEXPECTED = '받은 파일의 모양이 예상과 달라서 설치하지 않았습니다.';
const unexpected = () => new StepStop('failed', 'ARCHIVE_UNEXPECTED', UNEXPECTED);
const targetExists = (target: string) =>
  new StepStop(
    'needs-user',
    'TARGET_EXISTS',
    `${target}이(가) 이미 있어서 그대로 뒀습니다. 그것을 옮기거나 지운 뒤 다시 시도하세요.`,
  );

/** True, false, or undefined when `pgrep` did not say. Looks only; nothing here ever stops one. */
async function isMacProgramRunning(context: StepContext, name: string) {
  const result = await context.exec(
    { program: PGREP, args: ['-x', name] },
    { label: `pgrep: ${name}`, quiet: true },
  );
  if (result.code === 0) return true;
  return result.code === 1 ? false : undefined;
}

/** Whether a program runs, asked the way this computer answers (SPEC 3.3, 3.12). */
export function isRunningHere(context: StepContext, image: string) {
  return context.deps.check.platform === 'darwin'
    ? isMacProgramRunning(context, image)
    : isProgramRunning(context, image);
}

/** Git on macOS: Apple's own window installs it, and the user presses 설치 there (SPEC 3.12). */
export async function openDeveloperTools(
  context: StepContext,
  step: Step<'developer-tools'>,
): Promise<StepResult> {
  const judged = judge(await context.exec({ program: step.program, args: ['--install'] }));
  if (judged.failure) return judged;
  return {
    ran: true,
    needsUser: {
      reason: 'DEVELOPER_TOOLS_WINDOW',
      message:
        "화면에 뜬 창에서 '설치'를 누르세요. 설치가 끝나면 아래 줄의 도는 화살표(다시 확인)를 누르세요.",
    },
  };
}

/** Save the install script through the host list, then run what was saved (SPEC 3.3, 3.12). */
export async function runShellScript(context: StepContext, step: Step<'shell-script'>) {
  const { check, fetch: fetcher, files, directory } = context.deps;
  const bytes = await fetchBytes(step.url, {
    fetcher,
    cancel: context.cancelSignal,
    timeoutMs: context.remainingMs(),
  });
  const file = join(downloadsFolder(directory), `${context.item.id}-install.sh`);
  files.write(file, bytes);
  const run = async () =>
    judge(
      await context.exec(
        {
          program: step.shell,
          args: [file],
          env: { ...context.childEnv(), ...step.env },
          cwd: check.home,
        },
        { label: `${step.shell}: ${step.url}` },
      ),
    );
  try {
    return await (step.insideClaudeLock ? context.claudeLock(run) : run());
  } finally {
    cleanUp(files, context.log, file);
  }
}

/** The newest release of a source, saved and not yet checked; the caller hashes it before use. */
async function downloadLatest(context: StepContext, source: Step<'unpack-latest'>['source']) {
  const { fetch: fetcher, files, directory } = context.deps;
  const options = () => ({
    fetcher,
    cancel: context.cancelSignal,
    timeoutMs: context.remainingMs(),
  });
  const latest = await findLatest(source, (url) => fetchBytes(url, options()));
  context.log.line(`${context.item.id}: 최신 ${latest.version} (${latest.url})`);
  const file = await saveDownload(latest.url, directory, files, options());
  return { file, sha256: latest.sha256 };
}

/**
 * `gh` and `node`: the archive is hashed, then unpacked without its top folder. One file of it is
 * copied into place, or the whole of it becomes the target folder, which is never replaced.
 */
export async function unpackLatest(
  context: StepContext,
  step: Step<'unpack-latest'>,
): Promise<StepResult> {
  const { check, files, directory } = context.deps;
  const { place } = step;
  const whole = 'folder' in place;
  const target = context.path(whole ? place.folder : place.to);
  if (whole && check.exists(target)) throw targetExists(target);
  const id = randomUUID().slice(0, 8);
  // Next to the target when it becomes the target, so the rename stays on one disk.
  const unpacked = whole
    ? `${target}.unpack-${id}`
    : join(downloadsFolder(directory), `${context.item.id}-unpack-${id}`);
  const { file, sha256 } = await downloadLatest(context, step.source);
  try {
    await verifyInstaller(context, file, sha256);
    files.makeFolder(unpacked);
    const judged = judge(
      await context.exec({
        program: TAR,
        args: ['-xf', file, '-C', unpacked, '--strip-components', '1'],
      }),
    );
    if (judged.failure) return judged;
    if (whole) {
      if (check.exists(target)) throw targetExists(target);
      files.rename(unpacked, target);
      return { ran: true };
    }
    const from = posix.join(unpacked, place.file);
    if (!check.exists(from)) throw unexpected();
    files.makeFolder(posix.dirname(target));
    const temporary = `${target}.new-${id}`;
    try {
      files.copy(from, temporary);
      files.rename(temporary, target);
    } finally {
      cleanUp(files, context.log, temporary);
    }
    return { ran: true };
  } finally {
    cleanUp(files, context.log, file);
    cleanUp(files, context.log, unpacked);
  }
}

/** Past a cancel and the item's time: an image left attached would stay until the Mac restarts. */
async function detach(context: StepContext, mount: string) {
  const { check } = context.deps;
  for (const extra of [[], ['-force']]) {
    context.log.line(`$ hdiutil detach${extra.length ? ' -force' : ''}`);
    const result = await check.run({
      program: HDIUTIL,
      args: ['detach', mount, ...extra],
      env: context.childEnv(),
      timeoutMs: DETACH_TIMEOUT_MS,
    });
    context.log.result(result, { quiet: true });
    if (result.code === 0) return;
  }
}

/** The disk image is hashed and attached read only, and its app is copied (SPEC 3.12). */
export function installMacApp(context: StepContext, step: Step<'mac-app'>): Promise<StepResult> {
  return placeMacApp(context, step, async () => {
    const { file, sha256 } = await downloadLatest(context, step.source);
    return { file, verify: () => verifyInstaller(context, file, sha256) };
  });
}

const NOT_SIGNED = '내려받은 설치 파일이 만든 곳의 서명과 맞지 않아서 열지 않았습니다.';

/**
 * In place of a hash, for a publisher that states none (SPEC 3.12, ADR-020): the saved image must
 * be signed as `requirement` says. The signature seals the whole file, so a changed byte fails it.
 * `--strict` is for the image only: ego's own released app fails it, over Finder attributes its
 * publisher left in a framework (measured 2026-12-14), and the image seals those bytes already.
 */
async function verifySignature(
  context: StepContext,
  path: string,
  requirement: string,
  strict = true,
) {
  const result = await context.exec({
    program: CODESIGN,
    args: ['--verify', ...(strict ? ['--strict'] : []), `-R=${requirement}`, path],
  });
  if (result.spawnError || result.code !== 0)
    throw new StepStop('failed', 'SIGNATURE_MISMATCH', NOT_SIGNED);
}

/** The Slack app and ego lite: as Paseo's image, with its signature checked where a hash would be. */
export async function installSignedMacApp(
  context: StepContext,
  step: Step<'mac-signed-app'>,
): Promise<StepResult> {
  const placed = await placeMacApp(context, step, async () => {
    const { fetch: fetcher, files, directory } = context.deps;
    const options = () => ({
      fetcher,
      cancel: context.cancelSignal,
      timeoutMs: context.remainingMs(),
    });
    const latest = await findSigned(step.release, (url) => fetchBytes(url, options()));
    context.log.line(`${context.item.id}: 최신 ${latest.version ?? '버전'} (${latest.url})`);
    const file = await saveDownload(latest.url, directory, files, options());
    const { requirement } = latest;
    const { bundleId } = step;
    return {
      file,
      verify: () => verifySignature(context, file, requirement),
      verifyApp: bundleId
        ? (app) =>
            verifySignature(context, app, `${requirement} and identifier "${bundleId}"`, false)
        : undefined,
    };
  });
  return placed.failure || !step.note ? placed : { ...placed, note: step.note };
}

/** A saved disk image and the check it must pass before anything of it is used. */
type SavedImage = {
  file: string;
  verify: () => Promise<void>;
  /** What the app inside must pass too, before it is copied. */
  verifyApp?: (app: string) => Promise<void>;
};

async function placeMacApp(
  context: StepContext,
  step: { app: string; folder: string },
  download: () => Promise<SavedImage>,
): Promise<StepResult> {
  const { check, files, directory } = context.deps;
  const updating = context.precheck.status === 'installed';
  const folder = updating
    ? context.item.update?.folders
        .map(context.path)
        .find((dir) => check.exists(posix.join(dir, step.app)))
    : context.path(step.folder);
  if (!folder) throw unexpected();
  const target = posix.join(folder, step.app);
  if (!updating && check.exists(target)) throw targetExists(target);
  const id = randomUUID().slice(0, 8);
  const mount = join(downloadsFolder(directory), `${context.item.id}-mount-${id}`);
  const temporary = `${target}.installing-${id}`;
  const { file, verify, verifyApp } = await download();
  let attachTried = false;
  try {
    await verify();
    files.makeFolder(mount);
    attachTried = true;
    const attached = judge(
      await context.exec({
        program: HDIUTIL,
        args: ['attach', file, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount],
      }),
    );
    if (attached.failure) return attached;
    const source = posix.join(mount, step.app);
    if (!check.exists(source)) throw unexpected();
    await verifyApp?.(source);
    files.makeFolder(folder);
    const copied = judge(await context.exec({ program: DITTO, args: [source, temporary] }));
    if (copied.failure) return copied;
    const spec = context.item.check;
    if (spec.kind === 'file' && spec.version) {
      const version = appVersion(temporary, spec.version, check.readFile);
      if (!version || (updating && !isNewer(version, context.precheck.foundVersion)))
        throw unexpected();
    }
    await context.beforeInstaller?.();
    if (updating) {
      if (
        spec.kind !== 'file' ||
        appVersion(target, spec.version, check.readFile) !== context.precheck.foundVersion
      )
        throw new StepStop(
          'needs-user',
          'APP_CHANGED',
          '설치 상태가 바뀌었습니다. 다시 확인하세요.',
        );
      const previous = `${target}.previous-${id}`;
      files.rename(target, previous);
      try {
        files.rename(temporary, target);
      } catch (error) {
        files.rename(previous, target);
        throw error;
      }
      cleanUp(files, context.log, previous);
    } else {
      if (check.exists(target)) throw targetExists(target);
      files.rename(temporary, target);
    }
    return { ran: true };
  } finally {
    if (attachTried) await detach(context, mount);
    cleanUp(files, context.log, temporary);
    cleanUp(files, context.log, file);
    cleanUp(files, context.log, mount);
  }
}

function findUv(context: StepContext, folders: string[]) {
  const { check } = context.deps;
  const uv = findProgram('uv', folders.map(context.path), check.env, check.exists, check.platform);
  if (!uv) throw new StepStop('failed', 'UV_MISSING', 'uv를 찾지 못했습니다. 먼저 설치하세요.');
  return uv;
}

/** Python without the administrator-only .pkg: uv's own build (SPEC 3.12). */
export async function runUvPython(context: StepContext, step: Step<'uv-python'>) {
  const program = findUv(context, step.folders);
  return judge(
    await context.exec({
      program,
      args: ['python', 'install', step.version],
      cwd: context.deps.check.home,
    }),
  );
}

/**
 * The packages go in through uv: a Python managed by uv or Homebrew refuses a plain `pip install`
 * (PEP 668) and may have no pip. Only what the check found missing (SPEC 3.12).
 */
export async function runUvPip(context: StepContext, step: Step<'uv-pip'>) {
  const { check } = context.deps;
  const program = findUv(context, step.folders);
  const python = findProgram(
    step.program,
    step.folders.map(context.path),
    check.env,
    check.exists,
    check.platform,
  );
  if (!python)
    throw new StepStop('failed', 'PYTHON_MISSING', 'Python을 찾지 못했습니다. 먼저 설치하세요.');
  const packages = context.precheck.missingPackages?.length
    ? context.precheck.missingPackages
    : step.packages;
  return judge(
    await context.exec({
      program,
      args: ['pip', 'install', '--python', python, '--break-system-packages', ...packages],
      cwd: check.home,
    }),
  );
}

const PROFILE_LEFT = '터미널 설정 파일을 읽거나 쓰지 못해서 그대로 뒀습니다.';
const profileOpen = (message = PROFILE_LEFT) => new StepStop('needs-user', 'PROFILE_OPEN', message);

/**
 * Add the folders new terminals do not find yet to AccountSwitch's block in the shell profile. Only
 * what is missing, never twice, and nothing outside the block (SPEC 3.12). True when it wrote.
 */
function addToTerminalPath(context: StepContext, folders: string[]) {
  const { check, files } = context.deps;
  const path = profileFile(check.env, check.home, check.exists);
  if (!path)
    throw new StepStop(
      'needs-user',
      'SHELL_UNKNOWN',
      `쓰시는 셸의 설정 파일을 알 수 없어서 그대로 뒀습니다. 터미널 설정에 ${folders.join(', ')} 경로를 직접 추가하세요.`,
    );
  const file = readForEdit(files, path);
  if (file.state === 'read-error') throw profileOpen();
  if (file.state === 'not-text')
    throw profileOpen('터미널 설정 파일의 글자 형식이 달라서 그대로 뒀습니다.');
  const text = file.state === 'text' ? file.text : undefined;
  const missing = folders.filter(
    (folder) => !onTerminalPath(folder, check.startPath, text, check.home),
  );
  if (!missing.length) return false;
  let line: string;
  try {
    line = profileLine([...profileFolders(text, check.home), ...missing], check.home);
  } catch {
    throw profileOpen('경로에 쓸 수 없는 글자가 있어서 터미널 설정 파일을 그대로 뒀습니다.');
  }
  const next = applyMarkedBlock(text, PROFILE_START, PROFILE_END, line);
  if (next.problem)
    throw profileOpen('터미널 설정 파일의 AccountSwitch 표시가 예상과 달라서 그대로 뒀습니다.');
  try {
    if (text === undefined) files.write(path, next.text);
    else writeWithBackup(files, path, next.text);
  } catch {
    throw profileOpen();
  }
  context.log.line(`터미널 경로에 추가함: ${missing.join(', ')} (${posix.basename(path)})`);
  return true;
}

/** The `env` item on macOS. */
export function applyShellPath(context: StepContext, step: Step<'shell-path'>): StepResult {
  const changed = addToTerminalPath(context, step.folders.map(context.path));
  return { ran: true, ...(changed ? { note: '새로 여는 터미널부터 적용됩니다.' } : {}) };
}

/** The item's program is there, but new terminals do not find its folder (SPEC 3.12). */
function ensureMacItemOnPath(context: StepContext, item: SetupItem) {
  const { check } = context.deps;
  const present = (item.install.pathFolders ?? [])
    .map(({ folder, program }) => ({ folder: context.path(folder), program }))
    .filter(({ folder, program }) => programInFolder(folder, program, check.exists, 'darwin'));
  if (present.length) addToTerminalPath(context, [...new Set(present.map(({ folder }) => folder))]);
}

/** SPEC 3.5 step 4 and its macOS counterpart. */
export async function ensureOnPathHere(context: StepContext, item: SetupItem) {
  if (context.deps.check.platform === 'darwin') ensureMacItemOnPath(context, item);
  else await ensureItemOnPath(context, item);
}
