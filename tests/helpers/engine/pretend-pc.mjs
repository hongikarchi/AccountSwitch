// The pretend PCs of the setup tests, for an engine in a process of its own. A test describes one
// (`standIns.pc`) and reads from the file `calls` what the engine would have started, one JSON line
// each; without `calls` nothing may start.
import { appendFileSync, existsSync } from 'node:fs';
import { fakePc, PROGRAMS, SECRET } from '../setup-install-helpers.mjs';

const ended = (code, stdout = '') => ({ code, stdout, stderr: '', timedOut: false });
const DECLINED_CODE = 2316632332;
const GIT = `${PROGRAMS}\\Git\\cmd\\git.exe`;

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
  /** Ends when the file `finish` is there, with git installed, or when its own signal kills it. */
  hangs: (request, pc, { calls, finish }) =>
    new Promise((resolve) => {
      const look = setInterval(() => {
        if (!existsSync(finish)) return;
        pc.add(GIT);
        end(ended(0));
      }, 5);
      const end = (result) => {
        clearInterval(look);
        resolve(result);
      };
      request.signal.addEventListener('abort', () => {
        appendFileSync(calls, JSON.stringify({ aborted: 'winget' }) + '\n');
        end({ ...ended(null), cancelled: true });
      });
    }),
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
  return { checks: { ...checks, ...(platform ? { platform } : {}) }, install: pc.overrides };
}

/** A PC for checks: nothing is there but what the test names, and PATH stays as it is. */
function forChecks({ platform, home, listings = {}, claude, realFiles }) {
  return {
    checks: {
      ...(platform ? { platform } : {}),
      env: { PATH: 'C:\\stale', USERPROFILE: 'C:\\Users\\tester' },
      home: home ?? 'C:\\Users\\tester',
      exists: () => false,
      listFolders: () => [],
      listFiles: (path) => listings[path] ?? [],
      ...(realFiles ? {} : { readFile: () => undefined }),
      executable: () => claude,
      run: async () =>
        ended(
          0,
          JSON.stringify({
            machinePath: 'C:\\Windows\\System32',
            userPath: '',
            pythonUtf8: null,
            documents: null,
            executionPolicy: { CurrentUser: 'Undefined' },
          }),
        ),
    },
  };
}

export function pretendPc({ installs, ...description }) {
  const pc = installs ? forInstalls(description) : forChecks(description);
  const { run } = pc.checks;
  pc.checks.run = async (request) => {
    if (!description.calls) throw new Error('nothing may start here');
    const { program, args } = request;
    appendFileSync(description.calls, JSON.stringify({ program, args }) + '\n');
    return run(request);
  };
  return pc;
}
