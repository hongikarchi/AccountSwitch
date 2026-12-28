// A stand-in for the GitHub CLI, for tests of GitHub 연결 (SPEC 8.6). It never talks to GitHub.
// FAKE_GH_DIR holds `state.json` ({ login?, name?, state?, old?, failLogin?, failApi?, slowSetup? }), `calls.log` (one JSON
// array of arguments per run, with whether token variables reached it) and, for a sign-in,
// `approve`: the sign-in waits until that file exists, as gh waits for the browser approval.
// `seen.log` is what seen-by.mjs writes down.
// It prints a token-shaped string on purpose, so tests can check that none ever leaves the engine.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seenBy } from './seen-by.mjs';

const folder = process.env.FAKE_GH_DIR;
const file = join(folder, 'state.json');
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const args = process.argv.slice(2);
const TOKEN = 'gho_FAKEtokenFAKEtokenFAKEtokenFAKE0000';
appendFileSync(
  join(folder, 'calls.log'),
  JSON.stringify({ args, tokenEnv: !!(process.env.GH_TOKEN || process.env.GITHUB_TOKEN) }) + '\n',
);
seenBy('gh', folder);
const has = (flag) => args.includes(flag);

if (state.old && args.some((arg) => arg === '--json' || arg === '--clipboard')) {
  process.stderr.write(`unknown flag: ${has('--json') ? '--json' : '--clipboard'}\n`);
  process.exit(1);
}
const [group, command] = args;
// `gh api user --jq '{id,login,name}'`: the account, as the real filter would print it.
if (group === 'api' && command === 'user') {
  if (!state.login || state.failApi) process.exit(1);
  process.stdout.write(
    JSON.stringify({ id: 1234567, login: state.login, name: state.name ?? null }) + '\n',
  );
  process.exit(0);
}
if (group !== 'auth') process.exit(2);
if (command === 'status') {
  const hosts = state.login
    ? {
        'github.com': [
          {
            state: state.state ?? 'success',
            active: true,
            host: 'github.com',
            login: state.login,
            tokenSource: 'keyring',
            scopes: 'repo',
            gitProtocol: 'https',
            token: TOKEN,
          },
        ],
      }
    : {};
  if (!state.login) process.stderr.write('You are not logged into any GitHub hosts.\n');
  process.stdout.write(JSON.stringify({ hosts }));
  process.exit(0);
} else if (command === 'login') {
  process.stderr.write('\n! One-time code (AB12-CD34) copied to clipboard\n');
  process.stderr.write(
    'Open this URL to continue in your web browser: https://github.com/login/device\n',
  );
  process.stdout.write(`token ${TOKEN}\n`);
  const timer = setInterval(() => {
    if (!existsSync(join(folder, 'approve'))) return;
    clearInterval(timer);
    if (state.failLogin) process.exit(1);
    const now = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...now, login: 'octo-cat', state: 'success' }));
    process.stderr.write('✓ Authentication complete.\n✓ Logged in as octo-cat\n');
    process.exit(0);
  }, 20);
} else if (command === 'setup-git') {
  // Goes on once `set-up` is there.
  const timer = setInterval(() => {
    if (state.slowSetup && !existsSync(join(folder, 'set-up'))) return;
    clearInterval(timer);
    process.exit(0);
  }, 20);
} else if (command === 'logout') {
  if (!state.login) process.exit(1);
  writeFileSync(file, JSON.stringify({ ...state, login: undefined }));
  process.stderr.write(`✓ Logged out of github.com account ${state.login}\n`);
  process.exit(0);
} else process.exit(2);
