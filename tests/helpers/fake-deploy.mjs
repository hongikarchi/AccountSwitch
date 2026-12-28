// A stand-in for wrangler and vercel, for tests of Cloudflare 연결 and Vercel 연결 (SPEC 8.7). It
// never talks to Cloudflare or Vercel. Which one it plays is FAKE_DEPLOY_KIND, set by
// fake-wrangler.mjs or fake-vercel.mjs. FAKE_DEPLOY_DIR holds `state.json` ({ login?, expired?, portBusy?, ownTimeout?, hangAfter? }),
// `calls.log` (one JSON line per run: its arguments and whether a token variable or CI reached it)
// and, for a sign-in, `approve`: the sign-in waits until that file exists, as the CLI waits for
// the approval in the browser. The vercel sign-in runs in a child process of its own, as vercel's
// launcher runs its native program, and writes that child's pid to `grandchild.pid`, so tests can
// check that stopping the sign-in stops it too. It prints token-shaped strings on purpose, so
// tests can check that none ever leaves the engine. `seen.log` is what seen-by.mjs writes down.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seenBy } from './seen-by.mjs';

const folder = process.env.FAKE_DEPLOY_DIR;
const kind = process.env.FAKE_DEPLOY_KIND;
const file = join(folder, 'state.json');
const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
const state = read();
const save = (change) => writeFileSync(file, JSON.stringify({ ...read(), ...change }));
let args = process.argv.slice(2);
const grandchild = args[0] === '--grandchild';
if (grandchild) args = args.slice(1);
const TOKEN =
  kind === 'vercel' ? 'vca_FAKEtokenFAKEtokenFAKE0000' : 'cfat_FAKEtokenFAKEtokenFAKE0000';
const ENV = [
  'CLOUDFLARE_API_TOKEN',
  'CF_API_TOKEN',
  'CLOUDFLARE_API_KEY',
  'VERCEL_TOKEN',
  'VERCEL_AUTH_TOKEN',
  'WRANGLER_AUTH_URL',
  'CI',
];
if (!grandchild) {
  appendFileSync(
    join(folder, 'calls.log'),
    JSON.stringify({ args, tokenEnv: ENV.some((key) => process.env[key] !== undefined) }) + '\n',
  );
  seenBy(kind, folder);
}

/** Waits for the approval, then saves the login; hangs after it when told to. */
function waitForApproval(done) {
  const timer = setInterval(() => {
    if (!existsSync(join(folder, 'approve'))) return;
    clearInterval(timer);
    save({ login: kind === 'vercel' ? 'octo-cat' : 'octo@example.com', expired: false });
    process.stdout.write(`${done}\n`);
    // A CLI still asking something after it saved the login: it never ends by itself.
    if (state.hangAfter) setInterval(() => {}, 1000);
    else process.exit(0);
  }, 20);
}

const [command] = args;
if (kind === 'wrangler') {
  if (command === 'whoami') {
    if (state.login && !state.expired) {
      process.stdout.write(
        JSON.stringify({
          loggedIn: true,
          authType: 'OAuth Token',
          email: state.login,
          accounts: [{ name: 'Octo Team', id: 'abc' }],
          tokenPermissions: [TOKEN],
        }),
      );
      process.exit(0);
    }
    if (state.expired) {
      process.stderr.write(
        'Not logged in. Your auth token has expired and could not be refreshed, and the environment is non-interactive.\n',
      );
      process.exit(1);
    }
    process.stdout.write('{"loggedIn":false}');
    process.exit(1);
  } else if (command === 'login') {
    process.stdout.write('Attempting to login via OAuth...\n');
    if (state.ownTimeout) {
      process.stderr.write('Timed out waiting for authorization code, please try again.\n');
      process.exit(1);
    }
    if (state.portBusy) {
      process.stderr.write(
        'The OAuth callback server could not bind to localhost:8976 because the port is already in use.\n',
      );
      process.exit(1);
    }
    process.stdout.write(
      'Opening a link in your default browser: https://dash.cloudflare.com/oauth2/auth?response_type=code&client_id=fake&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth%2Fcallback&scope=account%3Aread&state=fakestate\n',
    );
    waitForApproval(`Successfully logged in. ${TOKEN}`);
  } else if (command === 'logout') {
    save({ login: undefined, expired: false });
    process.stdout.write('Successfully logged out.\n');
    process.exit(0);
  } else process.exit(2);
} else if (kind === 'vercel') {
  if (command === 'whoami') {
    if (state.login && !state.expired) {
      process.stdout.write(`${state.login}\n`);
      process.exit(0);
    }
    if (state.expired) {
      process.stderr.write('Error: The saved login is not valid or has expired.\n');
      process.exit(1);
    }
    process.stderr.write('> Logged out.\n');
    process.exit(1);
  } else if (command === 'login' && !grandchild) {
    // vercel's launcher runs the real program and waits for it.
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), '--grandchild', ...args],
      {
        stdio: 'inherit',
      },
    );
    writeFileSync(join(folder, 'grandchild.pid'), String(child.pid));
    child.once('exit', (code) => process.exit(code ?? 1));
  } else if (command === 'login') {
    process.stderr.write('\n  Visit https://vercel.com/oauth/device?user_code=ABCD-EFGH\n\n');
    process.stderr.write(`Waiting for authentication... ${TOKEN}\n`);
    waitForApproval('Congratulations! You are now signed in.');
  } else if (command === 'logout') {
    save({ login: undefined, expired: false });
    process.stderr.write('> Success! Logged out!\n');
    process.exit(0);
  } else process.exit(2);
} else process.exit(2);
