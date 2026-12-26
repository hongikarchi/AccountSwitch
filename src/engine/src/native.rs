//! The calls to the system that the standard library does not have, each with what makes it safe.
//! No other file may use `unsafe`.
#![allow(unsafe_code)]

/// Keeps the input and output of this engine to itself. Windows gives every program that is started
/// all handles marked as inheritable, and those that the PC program gave this engine are: a terminal
/// that stays open would hold them open as well, and the PC program would wait for their end.
#[cfg(windows)]
pub fn keep_own_streams() {
    use std::{
        io,
        os::windows::io::{AsRawHandle, RawHandle},
    };

    #[link(name = "kernel32")]
    extern "system" {
        fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
    }
    const HANDLE_FLAG_INHERIT: u32 = 1;
    for handle in [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ] {
        // SAFETY: it takes three numbers and changes one mark of a handle that this process owns
        // to its end. For a stream that is not there it only answers that it failed.
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
    }
}

/// Whether this process runs and this user may end it, as `process.kill(id, 0)` of Node asks:
/// another user's process refuses.
#[cfg(windows)]
pub fn is_own_process(id: u32) -> bool {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, id: u32) -> RawHandle;
        fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
    }
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_TIMEOUT: u32 = 258;
    let access = PROCESS_TERMINATE | PROCESS_QUERY_INFORMATION | SYNCHRONIZE;
    // SAFETY: both take numbers only. The handle is this function's own, and is closed at its end.
    unsafe {
        let handle = OpenProcess(access, 0, id);
        if handle.is_null() {
            return false;
        }
        let handle = OwnedHandle::from_raw_handle(handle);
        // One that has ended answers at once.
        WaitForSingleObject(handle.as_raw_handle(), 0) == WAIT_TIMEOUT
    }
}

/// The same question on a Mac.
#[cfg(unix)]
pub fn is_own_process(id: u32) -> bool {
    let mut ask = crate::running::hidden("/bin/kill");
    ask.args(["-0", &id.to_string()]);
    ask.status().is_ok_and(|status| status.success())
}

/// Calls `stop` when the system tells this program to end: Ctrl+C, or its window is closed.
#[cfg(windows)]
pub fn when_told_to_end(stop: fn()) {
    use std::sync::OnceLock;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetConsoleCtrlHandler(handler: extern "system" fn(u32) -> i32, add: i32) -> i32;
    }
    static STOP: OnceLock<fn()> = OnceLock::new();
    extern "system" fn told(_what: u32) -> i32 {
        if let Some(stop) = STOP.get() {
            stop();
        }
        0
    }
    let _ = STOP.set(stop);
    // SAFETY: `told` is there for as long as the program, and Windows calls it on a thread of its
    // own, where it may do what any thread may.
    unsafe { SetConsoleCtrlHandler(told, 1) };
}

/// Calls `stop` when the system tells this program to end: Ctrl+C, or `kill`.
#[cfg(unix)]
pub fn when_told_to_end(stop: fn()) {
    use std::{
        io::{pipe, PipeWriter, Read, Write},
        sync::OnceLock,
        thread,
    };

    extern "C" {
        fn signal(number: i32, handler: extern "C" fn(i32)) -> usize;
    }
    const SIGINT: i32 = 2;
    const SIGTERM: i32 = 15;
    static TOLD: OnceLock<PipeWriter> = OnceLock::new();
    extern "C" fn told(_number: i32) {
        if let Some(mut pipe) = TOLD.get() {
            let _ = pipe.write(&[1]);
        }
    }
    let Ok((mut told_here, tell)) = pipe() else {
        return;
    };
    let _ = TOLD.set(tell);
    thread::spawn(move || {
        if told_here.read_exact(&mut [0]).is_ok() {
            stop();
        }
    });
    for number in [SIGINT, SIGTERM] {
        // SAFETY: `told` is there for as long as the program. A signal can come in the middle of
        // anything, so all it does is to write one byte, which is allowed there.
        unsafe { signal(number, told) };
    }
}
