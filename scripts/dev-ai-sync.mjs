// `npm run dev:ai-sync [-- --dry-run] [-- --replace]`: apply this checkout's setup-content/claude/
// (rule files and skills) to this PC's ~/.claude with the app's own plan and writer, without a
// release (SPEC 3.11). The logic is in src/core/setup/dev-ai-sync.ts.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { executable } from '../src/core/cli.ts';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { listFiles, listFolders } from '../src/core/setup/checks.ts';
import { devAiSync, formatDevSync, parseDevSyncArgs } from '../src/core/setup/dev-ai-sync.ts';
import { realInstallFiles } from '../src/core/setup/install-deps.ts';
import { dataFolder } from '../src/server/data-folder.ts';

const args = parseDevSyncArgs(process.argv.slice(2));
const folder = dataFolder();
const result = await devAiSync({
  content: loadAiContent(),
  platform: process.platform,
  home: homedir(),
  codex: !!executable('codex-cli'),
  dataFolder: folder,
  read: (path) => {
    try {
      return readFileSync(path);
    } catch {
      return undefined;
    }
  },
  write: realInstallFiles.write,
  remove: realInstallFiles.remove,
  removeEmptyFolder: realInstallFiles.removeEmptyFolder,
  listFiles,
  listFolders,
  now: new Date(),
  ...args,
});
console.log(`Saved AI settings choices: ${folder}\n`);
console.log(formatDevSync(result, args.dryRun));
if (result.rows.some((row) => row.result === 'failed')) process.exitCode = 1;
