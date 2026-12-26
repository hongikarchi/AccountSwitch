// After a repository was cloned into a Paseo workspace that belongs to no project: one line for the
// agent about where work on a repository belongs (SPEC 3.11, ADR-050). Claude Code runs it in the
// background after a command that may have cloned. It decides nothing, and it says nothing about any
// other place or when something is not as expected.
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

const LINE =
  'This workspace belongs to no Paseo project. Work on a repository belongs in its own Paseo project (skill paseo-workflow); a clone here is fine for only looking.';

try {
  const {
    cwd,
    duration_ms: took,
    hook_event_name: hookEventName,
    tool_input: { command },
  } = JSON.parse(readFileSync(0));
  const home = (process.env.PASEO_HOME || '~/.paseo').replace(/^~(?=[\\/]|$)/, () => homedir());
  const root = realpathSync.native(join(home, 'workspaces'));
  const here = realpathSync.native(cwd);
  const inside = relative(root, here);
  const [name] = inside.split(sep);
  if (/\bclone\b/.test(command) && name && name !== '..' && !isAbsolute(inside)) {
    // Where to is not read from the command: what counts is a repository that appeared while it ran.
    const isNew = (folder) => {
      const git = statSync(join(folder, '.git'), { throwIfNoEntry: false });
      return git && git.birthtimeMs >= performance.timeOrigin - took - 1000;
    };
    const folders = [join(root, name), here].flatMap((folder) => [
      folder,
      ...readdirSync(folder).map((child) => join(folder, child)),
    ]);
    if (folders.some(isNew))
      console.log(
        JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: LINE } }),
      );
  }
} catch {
  // Nothing is said.
}
