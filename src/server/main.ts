import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSea } from 'node:sea';
import { setTimeout } from 'node:timers/promises';
import { restoreDefaultLogins } from '../core/accounts/restore.ts';
import { answerCheck } from '../core/setup/check-process.ts';
import { dataFolder } from './data-folder.ts';
import { keepToUser } from './folder-access.ts';
import { BLOCKED_PORTS } from './listen.ts';
import { runningApp } from './running-app.ts';
import { startServer } from './server.ts';
import { answerSetup } from './setup-process.ts';

// Start the local app and open it in the default browser. A second start opens the running one.
// --desktop: run under the PC program (src/desktop/shell), which shows the page in its own window:
// no browser, the address is given on standard output, and the app stops when its input closes.
const directory = dataFolder();
mkdirSync(directory, { recursive: true });
const launchFile = join(directory, 'launch.json');
const desktop = process.argv.includes('--desktop');
const noOpen = desktop || process.argv.includes('--no-open');
/** This program again (SPEC 3.4). */
const setupCheckProgram = [
  process.execPath,
  ...(isSea() ? [] : [process.argv[1]]),
  '--setup-check',
];

function open(url: string) {
  if (noOpen) return;
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore' }).unref();
}

// No top-level await: the installed executable runs this as one CommonJS script.
async function main() {
  // A running engine started this one for a setup check (SPEC 3.4).
  if (process.argv.includes('--setup-check')) return answerCheck(directory);
  // The Rust engine started this one for the setup (ADR-059).
  if (process.argv.includes('--setup')) return answerSetup({ directory, setupCheckProgram });
  // The uninstaller: give the CLIs their original logins back, then stop.
  if (process.argv.includes('--restore-default-login')) {
    const result = await restoreDefaultLogins(join(directory, 'profiles'));
    console.log(`AccountSwitch restored: ${result.restored.join(', ') || 'none'}`);
    for (const failure of result.failed) console.error(failure);
    process.exit(result.failed.length ? 1 : 0);
  }
  const running = await runningApp(launchFile).catch((error) => {
    // Two servers on one folder would both renew its logins, so this one does not start.
    console.error(error);
    // The window shows the last line.
    console.error(
      '이미 켜져 있는지 확인하지 못했습니다. 컴퓨터를 다시 시작한 뒤 AccountSwitch를 실행하세요.',
    );
    process.exit(1);
  });
  if (running) {
    open(running);
    // The PC program shows the running one instead (it does not own it).
    if (desktop) console.log(`AccountSwitch attached: ${running}`);
    else console.log(`AccountSwitch is already running: ${new URL(running).origin}`);
    process.exit(0);
  }

  const port = Number(process.env.ACCOUNTSWITCH_PORT) || 0;
  if (BLOCKED_PORTS.includes(port)) {
    console.error(
      `브라우저가 ${port}번 포트를 열지 않습니다. ACCOUNTSWITCH_PORT에 다른 번호를 넣으세요.`,
    );
    process.exit(1);
  }

  const kept = keepToUser(directory, launchFile).catch((error) =>
    console.error('Permissions of the data folder:', error),
  );
  // Not longer: a second start finds this one only once launch.json is written. Many files can take
  // minutes, and what is left is done while the app runs.
  await Promise.race([kept, setTimeout(3_000)]);
  const app = await startServer({
    directory,
    port,
    setupCheckProgram,
  });
  writeFileSync(launchFile, JSON.stringify({ url: app.launchUrl, pid: process.pid }), {
    mode: 0o600,
  });
  const stop = () => void app.close().finally(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (desktop) {
    // Only the PC program reads this output. Closing its input (or its end) stops the app.
    console.log(`AccountSwitch launch: ${app.launchUrl}`);
    process.stdin.on('end', stop).on('close', stop).resume();
    return;
  }
  console.log(`AccountSwitch: ${app.url}`);
  console.log('Closing this window stops AccountSwitch.');
  open(app.launchUrl);
}
void main().catch((error) => {
  console.error(error);
  console.error(error.message); // The window shows the last line.
  process.exit(1);
});
