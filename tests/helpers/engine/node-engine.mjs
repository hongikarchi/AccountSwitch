// The Node engine as the tests start it: the product's own start, src/server/main.ts, whose server
// gets the stand-ins that start-engine.mjs wrote into the environment. Only this file reads them,
// and for the Rust engine src/engine/src/stand_ins.rs, which is in no build but that of the tests: an
// installed engine has no such setting (engine-start.test.mjs).
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import './no-network.mjs';
import { keepToUser as setPermissions } from '../../../src/server/folder-access.ts';
import { startServer as start } from '../../../src/server/server.ts';
import { answerSetup as answer } from '../../../src/server/setup-process.ts';

const MAIN = new URL('../../../src/server/main.ts', import.meta.url).href;
const {
  addresses,
  clock,
  held,
  loginLimitMs,
  logins,
  minute,
  node,
  opened,
  pc,
  permissions,
  ports = [],
  programs = {},
  setupCheck,
  started,
  terminals = {},
  tried,
  writes,
} = JSON.parse(process.env.ACCOUNTSWITCH_TEST_STAND_INS);

// Each start of this program goes into the file `started`: for the setup, how often and until when
// the Rust engine has it (ADR-059).
if (started) {
  const line = JSON.stringify({ pid: process.pid, options: process.argv.slice(2) });
  fs.appendFileSync(started, line + '\n');
}

// The providers' addresses: { "https://api.anthropic.com": "http://127.0.0.1:<port>" }.
const { fetch } = globalThis;
globalThis.fetch = (url, init) => {
  const { origin, href } = new URL(url);
  const standIn = addresses?.[origin];
  return fetch(standIn ? standIn + href.slice(origin.length) : url, init);
};

// The ports that the system gives first, one by one, when it is asked for a free one.
const { listen } = net.Server.prototype;
net.Server.prototype.listen = function (port, ...rest) {
  return listen.call(this, port || (ports.shift() ?? 0), ...rest);
};

// As while another program holds a file open on Windows: it can be read but not replaced. `held`
// is a file that names it, for as long as it is there. Each attempt is a line in the file `tried`.
if (held) {
  const { renameSync } = fs;
  const isHeld = (file) => {
    try {
      return fs.realpathSync(file) === fs.readFileSync(held, 'utf8');
    } catch {
      return false; // Let go, perhaps between two looks.
    }
  };
  fs.renameSync = (from, to) => {
    if (isHeld(to)) {
      if (tried) fs.appendFileSync(tried, '\n');
      throw Object.assign(new Error('EPERM: ' + to), { code: 'EPERM' });
    }
    renameSync(from, to);
  };
}

// The accounts' own (src/engine/src/accounts/stand_ins.rs). `clock` is a file with how many
// milliseconds the clock is ahead, read at each look at it. `minute` is how many a minute takes: the
// one between two looks of auto switch, and the ten that a sign-in may take.
if (clock) {
  const { now } = Date;
  Date.now = () => now() + (fs.existsSync(clock) ? Number(fs.readFileSync(clock, 'utf8')) : 0);
}
if (minute) {
  const { setInterval, setTimeout } = globalThis;
  const taking = (ms) => (ms >= 60_000 ? (ms / 60_000) * minute : ms);
  globalThis.setInterval = (work, ms, ...rest) => setInterval(work, taking(ms), ...rest);
  globalThis.setTimeout = (work, ms, ...rest) => setTimeout(work, taking(ms), ...rest);
}
// Before a login or the list of accounts is written, its path goes into the file `writes.done`. What
// the file `writes.plan` says of it happens then, { "end": 2 }: the engine ends there, or
// { "refused": [3, "<path>"] }: the write fails, as on a full disk. A number counts from 0.
if (writes) {
  const { renameSync } = fs;
  const LOGINS = ['.credentials.json', '.claude.json', 'auth.json', 'profiles.json'];
  fs.renameSync = (from, to) => {
    if (LOGINS.includes(basename(to)) && fs.existsSync(writes.plan)) {
      const { end, refused = [] } = JSON.parse(fs.readFileSync(writes.plan, 'utf8'));
      const done = fs.existsSync(writes.done) ? fs.readFileSync(writes.done, 'utf8') : '';
      const number = done.split('\n').length - 1;
      fs.appendFileSync(writes.done, to + '\n');
      if (end === number) process.exit(1);
      if (refused.includes(number) || refused.includes(to))
        throw Object.assign(new Error('ENOSPC: ' + to), { code: 'ENOSPC' });
    }
    renameSync(from, to);
  };
}

/** What would open a window is written down in `opened` instead, one JSON line each. */
const open = (command, args, options) =>
  fs.appendFileSync(opened, JSON.stringify({ command, args, options }) + '\n');

// The browser that a start without the PC program opens.
const { execFile, execFileSync, spawn } = childProcess;
childProcess.spawn = (program, args, options) => {
  if (!['rundll32.exe', 'open', 'xdg-open'].includes(program)) return spawn(program, args, options);
  open(program, args, options);
  return { unref() {} };
};
// `programs` can name a script for these programs of the system too; without one they are the real ones.
const SYSTEM = ['icacls', 'lsof', 'netstat', 'security', 'whoami'];
const orScript = (program, args) => {
  const name = basename(program, '.exe');
  const script = SYSTEM.includes(name) && programs[name];
  return script ? [node, [script, ...args]] : [program, args];
};
childProcess.execFile = Object.assign(
  (program, args, ...rest) => execFile(...orScript(program, args), ...rest),
  {
    [promisify.custom]: (program, args, ...rest) =>
      execFile[promisify.custom](...orScript(program, args), ...rest),
  },
);
childProcess.execFileSync = (program, args, ...rest) =>
  execFileSync(...orScript(program, args), ...rest);
syncBuiltinESMExports();

/**
 * `terminals` says by folder how the start of a terminal ends: with an exit code (0 when it says
 * nothing), 'error', 'throw', or { output }: the real command line, whose terminal stays in the
 * console of the hidden cmd and prints into that file.
 */
function launcherSpawn(command, args, options) {
  open(command, args, options);
  const ends = terminals[options.cwd] ?? 0;
  if (ends === 'throw') throw new Error('bad argument');
  if (ends.output) {
    const quiet = args[0].replace('"start "', '"start /B "');
    if (quiet === args[0]) throw new Error('this would open a window');
    const output = fs.openSync(ends.output, 'w');
    return spawn(command, [quiet], { ...options, stdio: ['ignore', output, output] });
  }
  const child = Object.assign(new EventEmitter(), { kill: () => {} });
  setImmediate(() =>
    ends === 'error' ? child.emit('error', new Error('ENOENT')) : child.emit('exit', ends),
  );
  return child;
}
const paseoCli = (args) => ({
  program: process.execPath,
  args: [programs.paseo, ...args],
  env: { ELECTRON_RUN_AS_NODE: '1', PASEO_NODE_ENV: 'production' },
});

// The server keeps logins in files when it is made as on Windows, and in the keychain when it is made
// as on macOS: there `programs.security` stands in for Apple's program, on any computer.
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
const LOGINS_AS = { files: { value: 'win32' }, keychain: { value: 'darwin' } };
// The uninstaller's start makes no server.
if (LOGINS_AS[logins] && process.argv.includes('--restore-default-login'))
  Object.defineProperty(process, 'platform', LOGINS_AS[logins]);

/** Of the setup, for the server and for the process of it alone (ADR-059). */
async function setupOptions({ setupCheckProgram }) {
  const setup = pc && (await import('./pretend-pc.mjs')).pretendPc(pc);
  return {
    // A pretend PC is there only inside this process, so the checks stay in it too.
    setupCheckProgram: setupCheck ?? (pc ? undefined : setupCheckProgram),
    setupChecks: { platform: process.platform, ...setup?.checks },
    setupInstall: setup?.install,
  };
}

/** What main.ts gets for `./setup-process.ts`. */
export async function answerSetup(options) {
  answer({ ...options, ...(await setupOptions(options)) });
}

/** One that no test named is missing, never the real one; 'installed' is looked for as always. */
const connection = (name) =>
  programs[name] === 'installed' ? undefined : (programs[name] ?? null);

/** What main.ts gets for `./server.ts`. A sign-in to a service may take `loginLimitMs`. */
export async function startServer(options) {
  const setup = await setupOptions(options);
  if (LOGINS_AS[logins]) Object.defineProperty(process, 'platform', LOGINS_AS[logins]);
  try {
    return await start({
      ...options,
      ...setup,
      launcherSpawn,
      launcherPaseo: {
        platform: platform.value,
        // Without a stand-in it is looked for as always, in the scratch home that is all there is.
        ...(programs.paseo && { cli: () => paseoCli }),
        startDesktop: (program, args, env) => open(program, args, { env }),
      },
      secretStore: programs.security && { platform: 'darwin', security: programs.security },
      github: { gh: connection('gh'), git: connection('git'), timeoutMs: loginLimitMs },
      cloudflare: { program: connection('wrangler'), timeoutMs: loginLimitMs },
      vercel: { program: connection('vercel'), timeoutMs: loginLimitMs },
    });
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
}

/**
 * What main.ts gets for `./folder-access.ts`. The real one starts whoami and icacls, which can
 * outlive the engine on a slow PC, so it runs only for a test that looks at the permissions:
 * `permissions` is the file that says that they are done.
 */
export async function keepToUser(...where) {
  if (!permissions) return;
  try {
    await setPermissions(...where);
  } finally {
    fs.writeFileSync(permissions, '');
  }
}

const REPLACED = ['./server.ts', './folder-access.ts', './setup-process.ts'];
const replaced = new Set();
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== MAIN || !REPLACED.includes(specifier))
      return next(specifier, context);
    replaced.add(specifier);
    return { url: import.meta.url, shortCircuit: true };
  },
});
void import(MAIN).then(() => {
  // Without its stand-ins the engine would use the real programs and addresses.
  if (replaced.size === REPLACED.length) return;
  console.error('main.ts did not take the stand-ins');
  process.exit(1);
});
