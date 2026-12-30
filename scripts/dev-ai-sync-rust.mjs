// `npm run dev:ai-sync [-- --dry-run] [-- --replace]`: puts the rule files and the skills of this
// checkout (`setup-content/claude/`) into this PC's `~/.claude` without a release (SPEC 3.11). The Rust
// engine is built, which takes them in, and does it with the plan and the writer of the app.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargoBuild } from './cargo.mjs';

// A folder of its own: the tests build theirs with stand-ins, and may run at the same time.
const target = join('.build', 'ai-sync-target');
cargoBuild('src/engine', target);
const name = `accountswitch-engine${process.platform === 'win32' ? '.exe' : ''}`;
const program = fileURLToPath(new URL(join('..', target, 'debug', name), import.meta.url));
const options = ['--dev-ai-sync', ...process.argv.slice(2)];
process.exitCode = spawnSync(program, options, { stdio: 'inherit' }).status ?? 1;
