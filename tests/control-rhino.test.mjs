import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';

// Exercise the installed Yak listener before any other script initializes RhinoCode.
const pid = process.env.ACCOUNTSWITCH_TEST_RHINO_PID;
for (const [language, input, expected] of [
  ['python', 'import sys\nresult = str(sys.version_info.major)', '3'],
  ['csharp', 'return doc == RhinoDoc.ActiveDoc ? "active" : "other";', 'active'],
]) {
  test(
    `installed Rhino listener runs ${language} on first and cached calls`,
    { skip: !pid },
    () => {
      const sender = join(process.env.LOCALAPPDATA, 'AccountSwitch', 'control', 'control.exe');
      for (let i = 0; i < 2; i++) {
        const args = ['run', 'rhino', '--pid', pid, '--lang', language, '-'];
        const run = spawnSync(sender, args, { input, encoding: 'utf8', timeout: 120_000 });
        assert.ifError(run.error);
        assert.equal(run.status, 0, run.stdout || run.stderr);
        assert.deepEqual(JSON.parse(run.stdout), { ok: true, result: expected });
      }
    },
  );
}
