import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// Use a real local Windows pipe, with a stand-in for Blender's main thread.
test(
  'Blender startup listener serializes scripts and unregisters cleanly',
  {
    skip: process.platform !== 'win32',
  },
  () => {
    const probe = String.raw`
import concurrent.futures, json, os, sys, tempfile, time
from types import SimpleNamespace as Stub
import _winapi as win

registered = set()
undo = []
def step(mode, push):
    undo.append((mode, push))
    return control.ACCOUNTSWITCH_OT_step().execute(None)

sys.modules["bpy"] = Stub(
    app=Stub(background=False, timers=Stub(
        register=lambda cb, persistent: registered.add(cb),
        is_registered=registered.__contains__, unregister=registered.remove)),
    utils=Stub(register_class=registered.add, unregister_class=registered.remove),
    types=Stub(Operator=object), ops=Stub(accountswitch=Stub(step=step)))

def request(body):
    pipe = "\\\\.\\pipe\\" + control.PIPE
    h = win.CreateFile(pipe, 0xc0000000, 0, 0, 3, 0, 0)
    try:
        data = body.encode()
        win.WriteFile(h, len(data).to_bytes(4, "little"))
        win.WriteFile(h, data)
        size = int.from_bytes(win.ReadFile(h, 4)[0], "little")
        reply = bytearray()
        while len(reply) < size:
            reply.extend(win.ReadFile(h, min(size - len(reply), 65536))[0])
        return json.loads(reply)
    finally:
        win.CloseHandle(h)

with tempfile.TemporaryDirectory() as scratch:
    os.environ["LOCALAPPDATA"] = scratch
    sys.path.insert(0, "src/control/blender/src")
    import control
    control.register()
    try:
        assert json.loads(control.RECORD.read_bytes()) == dict(
            program="blender", pid=os.getpid(), pipe=control.PIPE, version=1)
        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            jobs = [pool.submit(request, body) for body in (
                "python\n# undo\nprint('한글'); result = 'x' * 100000",
                "python\nraise ValueError('실패')",
                "python\nimport threading; result = threading.current_thread() is threading.main_thread()",
            )]
            while not all(job.done() for job in jobs):
                time.sleep(control.poll())
            printed, error, main = [job.result() for job in jobs]
        assert printed == dict(ok=True, result="한글\n" + "x" * 100000)
        assert not error["ok"] and "ValueError: 실패" in error["error"]
        assert main == dict(ok=True, result="True")
        assert undo == [("EXEC_DEFAULT", True)]
    finally:
        control.unregister()
    assert not registered and not control.clients and not control.RECORD.exists()
`;
    const run = spawnSync('python', ['-B', '-X', 'utf8', '-c', probe], {
      cwd: new URL('../', import.meta.url),
      timeout: 15000,
      encoding: 'utf8',
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
  },
);
