// A stand-in for git, for tests of GitHub 연결's git settings (SPEC 8.6). It never touches a real
// git configuration. FAKE_GH_DIR holds `git.json` ({ config: { key: value }, broken?,
// failWrite? }), its "global" configuration, where `failWrite` is a key it cannot write,
// `git-calls.log`, one JSON array of arguments per run, and `seen.log` (seen-by.mjs).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seenBy } from './seen-by.mjs';

const folder = process.env.FAKE_GH_DIR;
const file = join(folder, 'git.json');
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const config = state.config ?? {};
const args = process.argv.slice(2);
appendFileSync(join(folder, 'git-calls.log'), JSON.stringify(args) + '\n');
seenBy('git', folder);

if (args[0] !== 'config' || args[1] !== '--global') process.exit(129);
if (state.broken) {
  process.stderr.write('fatal: bad config line 1 in file .gitconfig\n');
  process.exit(128);
}
if (args[2] === '--get') {
  if (!(args[3] in config)) process.exit(1);
  process.stdout.write(config[args[3]] + '\n');
  process.exit(0);
}
if (args.length === 4) {
  if (args[2] === state.failWrite) process.exit(4);
  writeFileSync(file, JSON.stringify({ ...state, config: { ...config, [args[2]]: args[3] } }));
  process.exit(0);
}
process.exit(129);
