//! Starting the programs of this computer, waiting for them and ending them: no shell, no console
//! window, and nothing is waited for without a limit.

use std::{
    env,
    ffi::{OsStr, OsString},
    io::Read,
    mem,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

/// What a program prints beyond this is read, so that it can go on, and dropped. Today's engine takes
/// 256 K characters as JavaScript counts them, and each is at most three bytes.
const MOST_OUTPUT: usize = 3 * 256 * 1024;
/// How long the last of the output may take once the program has ended.
const AFTER_END: Duration = Duration::from_secs(1);
/// How long ending a program may take.
const END_LIMIT: Duration = Duration::from_secs(5);
const LOOK_AGAIN: Duration = Duration::from_millis(20);

/// The process ids of what `output_of` waits for.
static RUNNING: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// A program of which nothing is seen. Its output goes nowhere unless the caller says otherwise.
pub fn hidden(program: impl AsRef<OsStr>) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    alone(program.as_ref(), CREATE_NO_WINDOW)
}

/// A program with windows of its own, which stays when this engine ends.
pub fn detached(program: impl AsRef<OsStr>) -> Command {
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    alone(
        program.as_ref(),
        DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
    )
}

fn alone(program: &OsStr, windows_flags: u32) -> Command {
    let mut command = Command::new(program);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, windows_flags);
    // The first of a group of processes, by which `end_all` finds what it started.
    #[cfg(unix)]
    {
        let _ = windows_flags;
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
    }
    command
}

/// Gives the program this engine's environment without `names`, in any letter case. A name that ends
/// with `_` stands for all that begin with it.
pub fn environment_without<'a>(command: &'a mut Command, names: &[&str]) -> &'a mut Command {
    let stays = |(name, _): &(OsString, OsString)| {
        let name = name.to_string_lossy().to_ascii_uppercase();
        !names.iter().any(|it| {
            let it = it.to_ascii_uppercase();
            name == it || (it.ends_with('_') && name.starts_with(&it))
        })
    };
    command.env_clear().envs(env::vars_os().filter(stays))
}

/// Runs a program to its end and gives what it printed. When the time is up it is ended with
/// everything it started, and what it had printed by then is the answer; one that cannot be started
/// has printed nothing.
pub fn output_of(command: &mut Command, limit: Duration) -> String {
    let mut running = RUNNING.lock().unwrap();
    let Ok(mut child) = command.stdout(Stdio::piped()).spawn() else {
        return String::new();
    };
    running.push(child.id());
    drop(running);
    let mut pipe = child.stdout.take().expect("piped above");
    let output = Arc::new(Mutex::new(Vec::new()));
    let reader = thread::spawn({
        let output = output.clone();
        move || {
            let mut part = [0; 8 * 1024];
            while let Ok(count @ 1..) = pipe.read(&mut part) {
                let mut output = output.lock().unwrap();
                if output.len() < MOST_OUTPUT {
                    output.extend_from_slice(&part[..count]);
                }
            }
        }
    });
    if wait(&mut child, limit).is_none() {
        end_all(child.id());
        wait(&mut child, AFTER_END);
    }
    RUNNING.lock().unwrap().retain(|id| *id != child.id());
    // A program that it left running can hold the output open for as long as it likes.
    let until = Instant::now() + AFTER_END;
    while !reader.is_finished() && Instant::now() < until {
        thread::sleep(LOOK_AGAIN);
    }
    let output = output.lock().unwrap();
    String::from_utf8_lossy(&output).into_owned()
}

/// How the program ended, or `None` when it still runs after this time.
pub fn wait(child: &mut Child, limit: Duration) -> Option<ExitStatus> {
    let until = Instant::now() + limit;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Some(status);
        }
        if Instant::now() >= until {
            return None;
        }
        thread::sleep(LOOK_AGAIN);
    }
}

/// Ends what `output_of` still waits for, when the engine is about to end itself. The lock is never
/// given back: whoever waited for one of them stops there, and starts nothing in its place.
pub fn end_running() {
    let running = RUNNING.lock().unwrap();
    running.iter().copied().for_each(end_all);
    mem::forget(running);
}

/// Ends a program that `hidden` made, and everything it started, by its process id. The systems'
/// own commands do that, as in `killOwnedProcess` of `src/core/cli.ts`.
fn end_all(id: u32) {
    let mut end = if cfg!(windows) {
        let mut end = hidden("taskkill.exe");
        end.args(["/PID", &id.to_string(), "/T", "/F"]);
        end
    } else {
        let mut end = hidden("/bin/kill");
        end.args(["-TERM", "--", &format!("-{id}")]);
        end
    };
    // That it cannot be ended, because it just did by itself, is what was wanted too.
    if let Ok(mut end) = end.spawn() {
        wait(&mut end, END_LIMIT);
    }
}

/// Keeps the input and output of this engine to itself. Windows gives every program that is started
/// all handles marked as inheritable, and those that the PC program gave this engine are: a terminal
/// that stays open would hold them open as well, and the PC program would wait for their end.
#[cfg(windows)]
#[allow(unsafe_code)] // The standard library has no call for it.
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

#[cfg(test)]
mod tests {
    use std::{fs, process::id};

    use super::*;

    const LONG: Duration = Duration::from_secs(30);

    /// A command line of this system's own shell: cmd's or sh's.
    fn shell(windows: &str, unix: &str) -> Command {
        let (program, options, line) = if cfg!(windows) {
            ("cmd.exe", &["/D", "/C"][..], windows)
        } else {
            ("/bin/sh", &["-c"][..], unix)
        };
        let mut command = hidden(program);
        command.args(options).arg(line);
        command
    }

    #[test]
    fn gives_what_a_program_printed_also_when_it_failed() {
        let line = "echo printed& exit 3";
        let output = output_of(&mut shell(line, "echo printed; exit 3"), LONG);
        assert_eq!(output.trim_end(), "printed");
        assert_eq!(output_of(&mut hidden("no-such-program"), LONG), "");
    }

    #[test]
    fn a_program_that_prints_too_much_still_ends() {
        let digits = "0123456789".repeat(20);
        let mut command = shell(
            &format!("for /L %i in (1,1,5000) do @echo {digits}"),
            "head -c 1000000 /dev/zero",
        );
        let started = Instant::now();
        let length = output_of(&mut command, LONG).len();
        assert!((MOST_OUTPUT..MOST_OUTPUT + 8 * 1024).contains(&length));
        assert!(started.elapsed() < LONG);
    }

    #[test]
    fn a_program_left_running_with_the_output_is_not_waited_for() {
        let mut command = shell(
            "echo printed& start /B ping.exe -n 8 127.0.0.1",
            "echo printed; sleep 8 &",
        );
        let started = Instant::now();
        assert!(output_of(&mut command, LONG).starts_with("printed"));
        assert!(started.elapsed() < Duration::from_secs(6));
    }

    #[test]
    fn when_the_time_is_up_everything_it_started_ends_too() {
        let folder = env::temp_dir().join(format!("accountswitch-running-{}", id()));
        fs::create_dir(&folder).unwrap();
        // The second program writes `late` when the first one alone is ended.
        let second =
            "@echo off\r\necho begun\r\nping.exe -n 8 127.0.0.1 >nul\r\necho late> late\r\n";
        fs::write(folder.join("second.cmd"), second).unwrap();
        let mut command = shell(
            "cmd.exe /D /C .\\second.cmd& rem",
            "(echo begun; sleep 7; echo late > late) & wait",
        );
        let output = output_of(command.current_dir(&folder), Duration::from_secs(4));
        assert_eq!(output.trim_end(), "begun");
        thread::sleep(Duration::from_secs(6));
        let late = folder.join("late").exists();
        fs::remove_dir_all(&folder).unwrap();
        assert!(!late);
    }
}
