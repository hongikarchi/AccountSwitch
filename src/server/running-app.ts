import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Whether that process listens on the port of 127.0.0.1, asked of the system. Rejects when the
 * system's program does not run. `account.mjs` and `secret.mjs` ask the same way (ADR-043).
 */
async function listening(pid: number, port: number) {
  const windows = process.platform === 'win32';
  const [program, args] = windows
    ? [`${process.env.SystemRoot}\\System32\\netstat.exe`, ['-ano', '-p', 'TCP']]
    : [
        '/usr/sbin/lsof',
        ['-nP', '-a', '-p', String(pid), `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t'],
      ];
  const out = await new Promise<string>((resolve, reject) =>
    // netstat lists every connection of the computer, which can pass the usual 1 MiB.
    execFile(
      program,
      args,
      { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 },
      // lsof ends with 1 when it finds nothing.
      (error, stdout) => (error && (windows || error.code !== 1) ? reject(error) : resolve(stdout)),
    ),
  );
  // netstat's word for the state is translated; a listener is the line with no other end.
  const line = windows
    ? new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s.*\\s${pid}\\s*$`, 'm')
    : new RegExp(`^${pid}$`, 'm');
  return line.test(out);
}

/**
 * The address, token included, of the app that runs on this data folder, from the file it leaves at
 * each start. After a crash the file stays, and another program can get the port or the process
 * number: undefined unless that process is this user's and is the one listening.
 */
export async function runningApp(launchFile: string) {
  let url: string;
  let pid: number;
  try {
    ({ url, pid } = JSON.parse(readFileSync(launchFile, 'utf8')));
    if (!Number.isInteger(pid) || pid < 1) return undefined;
    process.kill(pid, 0); // Signal 0 only asks; another user's process refuses.
  } catch {
    return undefined;
  }
  const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/#[\w-]+$/.exec(url)?.[1];
  return port && (await listening(pid, Number(port))) ? url : undefined;
}
