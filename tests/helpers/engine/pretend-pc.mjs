// The pretend PCs of the setup tests, for an engine in a process of its own. A test describes one
// (`standIns.pc`) and reads from the file `calls` what the engine would have started, one JSON line
// each; without `calls` nothing may start.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fakePc, PROGRAMS, SECRET } from '../setup-install-helpers.mjs';

const ended = (code, stdout = '') => ({ code, stdout, stderr: '', timedOut: false });
const DECLINED_CODE = 2316632332;
const GIT = `${PROGRAMS}\\Git\\cmd\\git.exe`;

/** Ends when the file `finish` is there, or when its own signal kills it. */
const untilFinish = ({ signal }, { calls, finish }, name) =>
  new Promise((resolve) => {
    const look = setInterval(() => existsSync(finish) && end(ended(0)), 5);
    const end = (result) => {
      clearInterval(look);
      resolve(result);
    };
    signal?.addEventListener('abort', () => {
      appendFileSync(calls, JSON.stringify({ aborted: name }) + '\n');
      end({ ...ended(null), cancelled: true });
    });
  });

/** What winget does on a pretend PC; without one of these it "succeeds" and changes nothing. */
const WINGET = {
  'installs git': (_request, pc) => {
    pc.add(GIT);
    return ended(0);
  },
  'installs git and prints a key': (_request, pc) => {
    pc.add(GIT);
    return ended(0, `done\nANTHROPIC_API_KEY=${SECRET}`);
  },
  'is declined': () => ended(DECLINED_CODE),
  // Git is declined once, then comes through. Everything else is always declined.
  'is declined, git only once': (request, pc) => {
    if (pc.named('winget').length === 1 || request.args[2] !== 'Git.Git')
      return ended(DECLINED_CODE);
    pc.add(GIT);
    return ended(0);
  },
  /** Git is installed in the end. */
  hangs: async (request, pc, files) => {
    const result = await untilFinish(request, files, 'winget');
    if (result.code === 0) pc.add(GIT);
    return result;
  },
};

/** A PC for whole install runs: every command, download and file lands in `fakePc`. */
function forInstalls({ winget, platform, calls, finish, ...options }) {
  const pc = fakePc({
    ...options,
    on: (request, name) =>
      name === 'winget' && winget ? WINGET[winget](request, pc, { calls, finish }) : undefined,
  });
  // The account lock stays the server's own, so a registration really queues with switches.
  const { exclusive: _fakeLock, ...checks } = pc.check;
  // The log is a real file, which the Rust engine reads itself for the page.
  const append = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, text);
  };
  const tail = (path, bytes) =>
    existsSync(path) ? readFileSync(path).subarray(-bytes) : Buffer.alloc(0);
  const install = { ...pc.overrides, files: { ...pc.overrides.files, append, tail } };
  return { checks: { ...checks, ...(platform ? { platform } : {}) }, install };
}

/**
 * A PC for checks: nothing is there but what the test names. PATH stays as it is; with `newPath` it is
 * the engine's own, and a check finds this one.
 */
function forChecks({ platform, home, listings = {}, claude, realFiles, newPath }) {
  return {
    checks: {
      ...(platform ? { platform } : {}),
      env: newPath ? process.env : { PATH: 'C:\\stale', USERPROFILE: 'C:\\Users\\tester' },
      ...(newPath ? { startPath: newPath } : {}),
      home: home ?? 'C:\\Users\\tester',
      exists: (path) => !!newPath && path.startsWith(newPath) && existsSync(path),
      listFolders: () => [],
      listFiles: (path) => listings[path] ?? [],
      ...(realFiles ? {} : { readFile: () => undefined }),
      executable: () => claude,
      run: async () =>
        ended(
          0,
          JSON.stringify({
            machinePath: newPath ?? 'C:\\Windows\\System32',
            userPath: '',
            pythonUtf8: null,
            documents: null,
            executionPolicy: { CurrentUser: 'Undefined' },
          }),
        ),
    },
  };
}

/**
 * `hangs: 'plugin'` or `'mcp'`: that command of Claude Code, which works with its login held, goes on
 * until the file `finish` is there.
 */
export function pretendPc({ installs, ...description }) {
  const pc = installs ? forInstalls(description) : forChecks(description);
  const { run } = pc.checks;
  pc.checks.run = async (request) => {
    if (!description.calls) throw new Error('nothing may start here');
    const { program, args } = request;
    appendFileSync(description.calls, JSON.stringify({ program, args }) + '\n');
    if (args[0] === description.hangs) return untilFinish(request, description, 'claude');
    return run(request);
  };
  return pc;
}
