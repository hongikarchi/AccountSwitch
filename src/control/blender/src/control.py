"""AccountSwitch user startup module for interactive Blender on Windows."""

import _winapi as win
import contextlib
import ctypes as c
import io
import json
import os
from pathlib import Path
import time
import traceback

import bpy


PID = os.getpid()
PIPE = f"AccountSwitch-control-blender-{PID}"
RECORD = (Path(os.environ["LOCALAPPDATA"]) / "AccountSwitch" / "control"
          / "instances" / f"blender-{PID}.json")
SLOTS = 4
REJECT_REMOTE_CLIENTS = 8
KERNEL = c.WinDLL("kernel32", use_last_error=True)
SECURITY = c.WinDLL("advapi32", use_last_error=True)
KERNEL.CreateNamedPipeW.restype = c.c_void_p


class SecurityAttributes(c.Structure):
    _fields_ = [("length", c.c_ulong), ("descriptor", c.c_void_p), ("inherit", c.c_int)]


def check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def user_security():
    # TokenUser begins with a SID pointer. -4 is the current process token.
    token = c.create_string_buffer(256)
    size = c.c_ulong()
    check(SECURITY.GetTokenInformation(c.c_void_p(-4), 1, token, len(token), c.byref(size)))
    sid = c.c_wchar_p()
    check(SECURITY.ConvertSidToStringSidW(c.c_void_p.from_buffer(token), c.byref(sid)))
    attrs = SecurityAttributes(c.sizeof(SecurityAttributes))
    try:
        check(SECURITY.ConvertStringSecurityDescriptorToSecurityDescriptorW(
            f"D:P(A;;GA;;;{sid.value})", 1, c.byref(attrs, SecurityAttributes.descriptor.offset), None))
    finally:
        KERNEL.LocalFree(sid)
    return attrs


def execute(code):
    output = io.StringIO()
    scope = {"__name__": "__main__", "bpy": bpy}
    try:
        with contextlib.redirect_stdout(output):
            exec(compile(code, "<AccountSwitch>", "exec"), scope)
        text = output.getvalue()
        if scope.get("result") is not None:
            text += str(scope["result"])
        return {"ok": True, "result": text}
    except BaseException:
        return {"ok": False, "error": traceback.format_exc()}


class ACCOUNTSWITCH_OT_step(bpy.types.Operator):
    bl_idname = "accountswitch.step"
    bl_label = "AccountSwitch"
    bl_options = {"UNDO", "INTERNAL"}

    def execute(self, context):
        self.__class__.reply = execute(self.__class__.source)
        # Even a failed script may have made partial edits. Keep undo available.
        return {"FINISHED"}


def dispatch(request):
    language, code = request.decode("utf-8").split("\n", 1)
    if language != "python":
        raise ValueError("Blender requires python")
    if code.partition("\n")[0].strip() != "# undo":
        return execute(code)
    op = ACCOUNTSWITCH_OT_step
    op.source, op.reply = code, None
    try:
        if "FINISHED" not in bpy.ops.accountswitch.step("EXEC_DEFAULT", True) or op.reply is None:
            raise RuntimeError("Blender did not finish the undo step")
        return op.reply
    finally:
        op.source = op.reply = None


def complete(operation, deadline=None):
    # Never block Blender while the sender is connecting, writing or reading.
    try:
        while win.WaitForSingleObject(operation.event, 0) == win.WAIT_TIMEOUT:
            if deadline and time.monotonic() >= deadline:
                raise TimeoutError("Sender timed out")
            yield
    except BaseException:
        operation.cancel()
        operation.GetOverlappedResult(True)
        raise
    count, error = operation.GetOverlappedResult(True)
    if error:
        raise c.WinError(error)
    return count


def read(handle, size, deadline):
    data = bytearray()
    while len(data) < size:
        op, _ = win.ReadFile(handle, min(65536, size - len(data)), overlapped=True)
        if not (yield from complete(op, deadline)):
            raise EOFError()
        data.extend(op.getbuffer())
    return data


def session(handle):
    try:
        yield  # Arm the generator's finally block before any client can complete.
        yield from complete(win.ConnectNamedPipe(handle, overlapped=True))
        deadline = time.monotonic() + 60
        size = int.from_bytes((yield from read(handle, 4, deadline)), "little")
        try:
            if size > 8 * 1024 * 1024:
                raise ValueError("Request exceeds 8 MiB")
            reply = dispatch((yield from read(handle, size, deadline)))
        except (ValueError, RuntimeError) as exc:
            reply = {"ok": False, "error": str(exc)}
        payload = json.dumps(reply, ensure_ascii=False).encode("utf-8", "replace")
        packet = len(payload).to_bytes(4, "little") + payload
        op, _ = win.WriteFile(handle, packet, overlapped=True)
        yield from complete(op, time.monotonic() + 60)
    except (OSError, EOFError):
        pass  # A disconnected sender must not trigger a retry.
    finally:
        win.CloseHandle(handle)


def listen(first=False):
    flags = win.PIPE_ACCESS_DUPLEX | win.FILE_FLAG_OVERLAPPED
    if first:
        flags |= win.FILE_FLAG_FIRST_PIPE_INSTANCE
    attrs = user_security()
    try:
        handle = KERNEL.CreateNamedPipeW(
            "\\\\.\\pipe\\" + PIPE, flags, REJECT_REMOTE_CLIENTS, SLOTS,
            65536, 65536, 0, c.byref(attrs))
        check(handle != win.INVALID_HANDLE_VALUE)
    finally:
        KERNEL.LocalFree(c.c_void_p(attrs.descriptor))
    client = session(handle)
    next(client)
    return client


clients = []


def poll():
    for _ in range(len(clients)):
        client = clients.pop(0)
        try:
            next(client)
        except StopIteration:
            clients.append(listen())
            return 0.001
        clients.append(client)
    return 0.02


def register():
    if bpy.app.background or clients:
        return
    bpy.utils.register_class(ACCOUNTSWITCH_OT_step)
    try:
        for index in range(SLOTS):
            clients.append(listen(first=index == 0))
        bpy.app.timers.register(poll, persistent=True)
        RECORD.parent.mkdir(parents=True, exist_ok=True)
        temp = RECORD.with_suffix(".tmp")
        temp.write_text(json.dumps(dict(program="blender", pid=PID, pipe=PIPE, version=1)),
                        encoding="utf-8")
        temp.replace(RECORD)
    except BaseException:
        unregister()
        raise


def unregister():
    if bpy.app.background:
        return
    if bpy.app.timers.is_registered(poll):
        bpy.app.timers.unregister(poll)
    while clients:
        clients.pop().close()
    bpy.utils.unregister_class(ACCOUNTSWITCH_OT_step)
    RECORD.unlink(missing_ok=True)
