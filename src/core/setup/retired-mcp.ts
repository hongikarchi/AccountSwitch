// Cleanup for versions before X.Y.Z, shipped in vA.B.C on YYYY-MM-DD; remove after YYYY-MM-DD (PLAN 4, #318: fill at release).
import { win32 } from 'node:path';
import type { CheckDeps } from './checks.ts';
import { StepStop } from './install-deps.ts';
import { readForEdit } from './install-rhino.ts';
import type { StepContext, StepResult } from './install-steps.ts';
import { isProgramRunning } from './install-windows.ts';
import { RHINOMCP_LAUNCHER, RHINO_SETTINGS } from './manifest.ts';
import { removeLegacyStartup } from './rhino-xml.ts';

type Path = (template: string) => string;

function targets(disk: CheckDeps, path: Path) {
  const packages = path('%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0');
  const plugins = ['rhinomcp', 'cordyceps']
    .map((name) => ({ name, root: win32.join(packages, name) }))
    .filter(({ root }) => disk.listFolders(root).some((folder) => /^\d/.test(folder)));
  const labels = new Set(plugins.map((p) => p.name));
  const scripts: { file: string; relative: string }[] = [];
  const launcher = path(RHINOMCP_LAUNCHER);
  if (disk.exists(launcher)) {
    labels.add('Rhino 실행기');
    scripts.push({ file: launcher, relative: win32.basename(launcher) });
  }
  const blender = path('%APPDATA%\\Blender Foundation\\Blender');
  for (const series of disk.listFolders(blender)) {
    if (!/^\d+\.\d+$/.test(series)) continue;
    for (const [folder, module] of [
      ['addons', 'blender_mcp_addon'],
      ['startup', 'accountswitch_blender_mcp'],
    ] as const) {
      const dir = win32.join(blender, series, 'scripts', folder);
      const cache = win32.join(dir, '__pycache__');
      const files = [
        win32.join(dir, module + '.py'),
        ...disk
          .listFiles(cache)
          .filter(
            (name) =>
              name.startsWith(module + '.') &&
              name.endsWith('.pyc') &&
              win32.basename(name) === name,
          )
          .map((name) => win32.join(cache, name)),
      ];
      for (const file of files) {
        if (!disk.exists(file)) continue;
        labels.add('Blender MCP');
        scripts.push({ file, relative: win32.relative(blender, file) });
      }
    }
  }
  const settings = path(RHINO_SETTINGS);
  const xml = disk.readFile(settings)?.toString('utf8') ?? '';
  const updated = removeLegacyStartup(xml);
  if (updated !== xml) labels.add('Rhino 시작 명령');
  return { plugins, scripts, launcher, settings, xml, updated, labels };
}

export function checkRetiredMcp(disk: CheckDeps, path: Path) {
  const { labels } = targets(disk, path);
  return labels.size
    ? {
        status: 'version-mismatch' as const,
        message: [...labels].join(' · ') + ' 항목이 남아 있습니다.',
      }
    : { status: 'installed' as const };
}

async function requireClosed(context: StepContext) {
  for (const image of ['Rhino.exe', 'blender.exe']) {
    const running = await isProgramRunning(context, image);
    if (running !== false)
      throw new StepStop(
        'needs-user',
        running ? 'APP_RUNNING' : 'APP_STATE_UNKNOWN',
        running
          ? 'Rhino와 Blender를 닫고 다시 시도하세요.'
          : 'Rhino와 Blender가 닫혔는지 확인하지 못했습니다. 다시 시도하세요.',
      );
  }
}

export async function removeRetiredMcp(context: StepContext): Promise<StepResult> {
  if (!context.replace)
    throw new StepStop('needs-user', 'REPLACE_NOT_CONFIRMED', '정리할 항목을 확인하세요.');
  await requireClosed(context);
  const { files, check, directory, now } = context.deps;
  const { plugins, scripts, launcher, settings, xml, updated } = targets(check, context.path);
  const yak = context.path('%ProgramFiles%\\Rhino 8\\System\\Yak.exe');
  if (plugins.length && !check.exists(yak))
    throw new StepStop('needs-user', 'YAK_MISSING', 'Rhino 8 패키지 관리자를 찾지 못했습니다.');
  const folder = win32.join(directory, 'backups', 'retired-mcp-' + now().getTime());
  try {
    files.makeFolder(folder);
    for (const { name, root } of plugins) files.copyTree(root, win32.join(folder, name));
    for (const { file, relative } of scripts) {
      const dest = win32.join(folder, relative);
      files.makeFolder(win32.dirname(dest));
      files.copy(file, dest);
    }
    if (xml !== updated) {
      const current = readForEdit(files, settings);
      if (current.state !== 'text' || current.text !== xml) throw new Error();
      files.copy(settings, win32.join(folder, win32.basename(settings)));
    }
  } catch {
    throw new StepStop(
      'failed',
      'BACKUP_FAILED',
      '백업하지 못해 정리를 중단했습니다. 파일 접근 권한과 여유 공간을 확인하세요.',
    );
  }
  context.log.line('이전 연결 백업 폴더 ' + folder);
  await requireClosed(context);
  for (const { name } of plugins) {
    const result = await context.exec({ program: yak, args: ['uninstall', name] });
    if (result.code !== 0)
      throw new StepStop(
        'failed',
        'YAK_FAILED',
        name + ' 플러그인을 지우지 못했습니다. 다시 정리해 주세요.',
      );
    await requireClosed(context);
  }
  if (xml !== updated) {
    if (files.read(settings)?.toString('utf8') !== xml)
      throw new StepStop(
        'needs-user',
        'SETTINGS_CHANGED',
        'Rhino 설정이 바뀌었습니다. 다시 정리해 주세요.',
      );
    files.write(settings, updated);
  }
  for (const { file } of scripts) files.remove(file);
  if (scripts.some((s) => s.file === launcher)) files.removeEmptyFolder(win32.dirname(launcher));
  return { ran: true, note: '이전 연결을 지웠습니다. 백업 폴더는 ' + folder + '입니다.' };
}
