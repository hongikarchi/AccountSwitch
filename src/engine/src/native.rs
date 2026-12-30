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

/// Has Windows end a program as soon as this engine is gone, also when that was killed or crashed.
/// What the program starts itself is left alone, such as an app that an installer opens. Node does
/// the same with what it starts, with these four marks.
#[cfg(windows)]
pub fn end_with_this_engine(program: &std::process::Child) {
    use std::{
        ffi::c_void,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        ptr,
        sync::OnceLock,
    };

    /// `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`, of which only the marks are used.
    #[derive(Default)]
    #[repr(C)]
    struct Limits {
        times: [i64; 2],
        marks: u32,
        working_set: [usize; 2],
        processes: u32,
        affinity: usize,
        classes: [u32; 2],
        input_output: [u64; 6],
        memory: [usize; 4],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(security: *const c_void, name: *const u16) -> RawHandle;
        fn SetInformationJobObject(
            job: RawHandle,
            what: i32,
            limits: *const Limits,
            length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
    }
    const EXTENDED_LIMITS: i32 = 9;
    const DIE_ON_UNHANDLED_EXCEPTION: u32 = 0x0400;
    const BREAKAWAY_OK: u32 = 0x0800;
    const SILENT_BREAKAWAY_OK: u32 = 0x1000;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;
    /// Never closed here, so that Windows closes it when this process ends.
    static JOB: OnceLock<Option<OwnedHandle>> = OnceLock::new();
    let job = JOB.get_or_init(|| {
        let limits = Limits {
            marks: DIE_ON_UNHANDLED_EXCEPTION
                | BREAKAWAY_OK
                | SILENT_BREAKAWAY_OK
                | KILL_ON_JOB_CLOSE,
            ..Limits::default()
        };
        // SAFETY: a job without a name, and with a handle that no other program inherits, needs no
        // more than two nulls. The handle is this function's own from here on. The limits have the
        // form and the length that Windows expects, and are only read.
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return None;
            }
            let job = OwnedHandle::from_raw_handle(job);
            let length = size_of::<Limits>() as u32;
            let set =
                SetInformationJobObject(job.as_raw_handle(), EXTENDED_LIMITS, &limits, length);
            (set != 0).then_some(job)
        }
    });
    if let Some(job) = job {
        // SAFETY: it takes two handles that are open, as both are borrowed here. For a program that
        // has ended already it only answers that it failed.
        unsafe { AssignProcessToJobObject(job.as_raw_handle(), program.as_raw_handle()) };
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

/// The date and the time here, such as `2026-12-31 23:59:59`.
#[cfg(windows)]
pub fn local_time() -> String {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut [u16; 8]);
    }
    let mut time = [0; 8];
    // SAFETY: it fills in a `SYSTEMTIME`, which is eight numbers of 16 bits.
    unsafe { GetLocalTime(&mut time) };
    let [year, month, _, day, hour, minute, second, _] = time;
    format!("{year}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}")
}

/// The same on a Mac.
#[cfg(unix)]
pub fn local_time() -> String {
    let mut date = crate::running::hidden("/bin/date");
    let told = date
        .arg("+%F %T")
        .stdout(std::process::Stdio::piped())
        .output();
    let told = told.map(|it| it.stdout).unwrap_or_default();
    String::from_utf8_lossy(&told).trim().to_owned()
}

/// What `dpapi` does with the data.
pub enum Dpapi {
    Protect,
    Unprotect,
}

/// Seals data for the user of this process with the Data Protection API, or opens it again.
/// `entropy` has to be the same both times. `None` when Windows refuses: it is another user's, or
/// damaged.
#[cfg(windows)]
pub fn dpapi(what: Dpapi, data: &[u8], entropy: &[u8]) -> Option<zeroize::Zeroizing<Vec<u8>>> {
    use std::{ffi::c_void, ptr, slice};
    use zeroize::{Zeroize, Zeroizing};

    #[repr(C)]
    struct Blob {
        length: u32,
        bytes: *mut u8,
    }
    /// Both take the same: the data, a description, the entropy, two that are not used, the flags,
    /// and where the answer goes.
    type Call = unsafe extern "system" fn(
        *const Blob,
        *const c_void,
        *const Blob,
        *const c_void,
        *const c_void,
        u32,
        *mut Blob,
    ) -> i32;
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data: *const Blob,
            description: *const c_void,
            entropy: *const Blob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            answer: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            data: *const Blob,
            description: *const c_void,
            entropy: *const Blob,
            reserved: *const c_void,
            prompt: *const c_void,
            flags: u32,
            answer: *mut Blob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 1;
    let blob = |bytes: &[u8]| {
        Some(Blob {
            length: bytes.len().try_into().ok()?,
            bytes: bytes.as_ptr().cast_mut(),
        })
    };
    let (data, entropy) = (blob(data)?, blob(entropy)?);
    let mut answer = Blob {
        length: 0,
        bytes: ptr::null_mut(),
    };
    let call: Call = match what {
        Dpapi::Protect => CryptProtectData,
        Dpapi::Unprotect => CryptUnprotectData,
    };
    // SAFETY: the two blobs name memory that is there until the call returns, and which it only
    // reads; what may be left out is null. When it answers yes, the last blob names memory of that
    // length that is this function's own, and is given back once and not used after.
    unsafe {
        let none = ptr::null();
        let done = call(
            &data,
            none,
            &entropy,
            none,
            none,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut answer,
        );
        if done == 0 || answer.bytes.is_null() {
            return None;
        }
        let given = slice::from_raw_parts_mut(answer.bytes, answer.length as usize);
        let copy = Zeroizing::new(given.to_vec());
        given.zeroize();
        LocalFree(answer.bytes.cast());
        Some(copy)
    }
}

/// Only Windows has it.
#[cfg(not(windows))]
pub fn dpapi(_: Dpapi, _: &[u8], _: &[u8]) -> Option<zeroize::Zeroizing<Vec<u8>>> {
    None
}
