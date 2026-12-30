// Starts what was built and looks which of the two engines answers. For the runners of
// .github/workflows/release.yml alone: it starts real engines, and a second engine on a computer with
// accounts would renew their logins and sign them out.
//   node scripts/check-app.mjs server            the Rust engine as the PC program starts it
//   node scripts/check-app.mjs app               the installed program as a person opens it
//   node scripts/check-app.mjs app-without-rust  the same after a virus scanner took the Rust engine
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openPage } from '../tests/helpers/engine/start-engine.mjs';

if (!process.env.GITHUB_ACTIONS) {
  console.error(
    'Only on a runner of GitHub: a second engine signs the accounts of a computer out.',
  );
  process.exit(1);
}
const [what] = process.argv.slice(2);
assert.ok(['server', 'app', 'app-without-rust'].includes(what), 'server, app or app-without-rust');
const root = fileURLToPath(new URL('..', import.meta.url));
const mac = process.platform === 'darwin';
const [RUST, NODE] = ['AccountSwitch-engine', 'AccountSwitch-setup'].map((name) =>
  mac ? name : name + '.exe',
);
const app = mac
  ? join(root, 'release', 'mac', 'AccountSwitch.app')
  : join(root, 'release', 'app', 'AccountSwitch.exe');
const engines =
  what === 'server'
    ? join(root, 'release', 'engine')
    : mac
      ? join(app, 'Contents', 'MacOS')
      : join(root, 'release', 'app', 'engine');
const data =
  what === 'server'
    ? mkdtempSync(join(tmpdir(), 'check-app-'))
    : mac
      ? join(homedir(), 'Library', 'Application Support', 'AccountSwitch')
      : join(process.env.LOCALAPPDATA, 'AccountSwitch');
const away = join(root, 'release', 'taken-away');
const expected = what === 'app-without-rust' ? NODE : RUST;

/** The programs of this app that run now, by process number. */
function running() {
  const lines = mac
    ? execFileSync('ps', ['-Axo', 'pid=,comm='], { encoding: 'utf8' })
    : execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  const form = mac ? /^\s*(?<pid>\d+) (?<name>.*)$/gm : /^"(?<name>[^"]*)","(?<pid>\d+)"/gm;
  const all = [...lines.matchAll(form)].map(({ groups }) => [+groups.pid, basename(groups.name)]);
  return new Map(all.filter(([, name]) => name.startsWith('AccountSwitch')));
}

async function until(done, seconds, problem) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await setTimeout(200)) {
    const value = done();
    if (value) return value;
  }
  assert.fail(problem);
}

function start() {
  if (what === 'server') {
    const env = { ...process.env, ACCOUNTSWITCH_DATA: data };
    const stdio = ['pipe', 'ignore', 'inherit'];
    const child = spawn(join(engines, RUST), ['--desktop'], { env, stdio });
    return () => child.stdin.end();
  }
  if (mac) {
    execFileSync('open', [app]);
    return () => execFileSync('osascript', ['-e', 'tell application "AccountSwitch" to quit']);
  }
  spawn(app, { detached: true, stdio: 'ignore' }).unref();
  return () => execFileSync(app, ['--quit']);
}

/** A picture of the screen. On Windows it says whether the window, in the middle, shows its page yet. */
function takePicture() {
  const file = join(process.env.RUNNER_TEMP, `window-${what}.png`);
  if (mac) {
    execFileSync('screencapture', ['-x', file]);
    return true;
  }
  const script = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [Windows.Forms.SystemInformation]::VirtualScreen
    $picture = New-Object Drawing.Bitmap $screen.Width, $screen.Height
    [Drawing.Graphics]::FromImage($picture).CopyFromScreen($screen.Location, [Drawing.Point]::Empty, $screen.Size)
    $picture.Save($env:PICTURE)
    $seen = foreach ($x in -120..119) { foreach ($y in -100..99) {
      $picture.GetPixel($screen.Width / 2 + 2 * $x, $screen.Height / 2 + 2 * $y).ToArgb() } }
    $colours = @($seen | Group-Object -NoElement | Sort-Object Count -Descending)
    # ShellForm.cs: the window before its page, with or without a line of text.
    $before = [Drawing.Color]::FromArgb(32, 33, 36).ToArgb()
    [int]($colours.Count -gt 20 -and $colours[0].Name -ne $before)`;
  const env = { ...process.env, PICTURE: file };
  const said = execFileSync('powershell', ['-NoProfile', '-Command', script], {
    env,
    encoding: 'utf8',
  });
  return said.trim() === '1';
}

function errorLog() {
  const logs = join(data, 'logs');
  const names = existsSync(logs) ? readdirSync(logs) : [];
  const own = names.filter((name) => name.startsWith('engine-stderr'));
  return own.map((name) => readFileSync(join(logs, name), 'utf8')).join('');
}

const launchFile = join(data, 'launch.json');
rmSync(launchFile, { force: true });
if (what === 'app-without-rust') renameSync(join(engines, RUST), away);
try {
  const quit = start();
  const launch = await until(
    () => existsSync(launchFile) && JSON.parse(readFileSync(launchFile, 'utf8') || 'null'),
    60,
    'No engine said its address.',
  );
  assert.equal(running().get(launch.pid), expected, 'the engine that answers');
  const isNode = readFileSync(join(engines, expected)).includes('NODE_SEA_FUSE');
  assert.equal(isNode, expected === NODE, `whether there is a Node in ${expected}`);

  const url = new URL(launch.url).origin;
  assert.equal((await fetch(url)).status, 200, 'the page');
  assert.equal((await fetch(url + '/api/v1/accounts')).status, 401, 'without a session');
  const ask = await openPage({ url, launchUrl: launch.url });
  assert.equal((await ask('GET', '/api/v1/accounts'))[0], 200, 'the accounts');
  assert.equal((await ask('GET', '/api/v1/setup/log'))[0], 200, 'the log of the setup');
  // The Rust engine starts the Node engine for this; the Node engine answers itself.
  assert.equal((await ask('POST', '/api/v1/setup/cancel'))[0], 409, 'no install to cancel');
  const names = [...running().values()];
  console.log(`${expected} answers. Running: ${names.join(', ')}`);
  assert.equal(names.includes(NODE), true, 'the Node engine does the setup');
  assert.equal(names.includes(RUST), expected === RUST);
  if (what !== 'server') {
    const from = Date.now();
    await setTimeout(4000); // The window draws the page.
    // The first WebView2 of a computer takes longer.
    await until(takePicture, 60, 'The window shows no page.');
    if (!mac) console.log(`The window shows its page after ${Date.now() - from} ms.`);
  }

  quit();
  await until(() => running().size === 0, 25, 'Something still runs after quitting.');
  console.log('Nothing of it runs after quitting.');
  if (what === 'app-without-rust')
    assert.match(errorLog(), /\[shell\] .*engine/, 'the log says why the Node engine runs');
} catch (error) {
  console.error('Running:', running(), '\nThe error log:\n' + errorLog());
  if (what !== 'server') takePicture();
  throw error;
} finally {
  if (existsSync(away)) renameSync(away, join(engines, RUST));
}
