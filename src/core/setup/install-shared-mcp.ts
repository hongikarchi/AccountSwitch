// Cleanup for versions before 0.3.28, shipped in v0.3.28 on 2026-12-14; remove after 2027-06-14 (PLAN 4).
import { backupFolderOf, removeOldBackups } from './install-ai-settings.ts';
import { StepStop, type StepContext, type StepResult } from './install-context.ts';
import { placesOf } from './ai-settings.ts';
import { codexCleanUp, programNames, sharedClaudeServers } from './shared-mcp.ts';

// SPEC 3.3 and 3.7, ADR-033: remove the connections that earlier versions registered for every
// project. Only after the user said yes, only entries that are still what AccountSwitch wrote when
// the step reads them, each file's saved before the first one goes. An entry of Codex CLI that a
// project leans on stays.

const FAILED = '공통 연결을 다 지우지 못했습니다. 로그를 확인해 보세요.';
const UNREADABLE = 'Claude Code 설정 파일을 읽지 못해서 그대로 뒀습니다. 다시 시도해 보세요.';

export async function removeSharedMcp(context: StepContext): Promise<StepResult> {
  const { check, files, now } = context.deps;
  if (!context.replace) throw new StepStop('needs-user', 'REPLACE_NOT_CONFIRMED', FAILED);
  const places = placesOf(check.platform, check.home);
  const folder = backupFolderOf(places, check.home, now(), 'mcp');
  const removed: string[] = [];

  /** The program's own command takes the entry out, so the rest of its file stays as it is. */
  const remove = async (program: string, args: string[], names: string[]) => {
    for (const name of names) {
      // Its output is not logged: `mcp` commands can print settings (SPEC 3.7).
      const request = { program, args: [...args, name], cwd: check.home };
      const result = await context.exec(request, { quiet: true });
      if (result.code !== 0) throw new StepStop('failed', 'MCP_FAILED', FAILED);
      removed.push(name);
    }
  };

  const claude = check.executable('claude-cli');
  if (claude)
    await context.claudeLock(async () => {
      const config = files.read(places.join(check.home, '.claude.json'));
      const found = config ? sharedClaudeServers(config, context.path) : {};
      if (!found) throw new StepStop('failed', 'MCP_FAILED', UNREADABLE);
      const names = Object.keys(found);
      if (!names.length) return;
      const text = JSON.stringify({ mcpServers: found }, null, 2) + '\n';
      files.write(places.join(folder, 'claude.json'), text);
      await remove(claude, ['mcp', 'remove', '-s', 'user'], names);
    });

  const codex = check.executable('codex-cli');
  const file = places.join(check.home, '.codex', 'config.toml');
  const config = codex && files.read(file);
  if (codex && config) {
    const { readFileLater, timeouts } = check;
    const { remove: found } = await codexCleanUp(
      config,
      file,
      context.path,
      readFileLater,
      timeouts.projectsMs,
    );
    const names = Object.keys(found);
    if (names.length) {
      files.write(places.join(folder, 'codex-config.toml'), Object.values(found).join('\n'));
      await remove(codex, ['mcp', 'remove'], names);
    }
  }
  if (!removed.length) return { ran: true };
  const disk = { listFolders: check.listFolders, remove: files.remove };
  removeOldBackups(disk, places, check.home, folder, 'mcp');
  return {
    ran: true,
    note: `${programNames(removed)} 공통 연결을 지웠습니다. 백업은 ${places.show(folder)} 에 있습니다.`,
  };
}
