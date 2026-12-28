//! Starting the programs of this computer, waiting for them and ending them: no shell, no console
//! window, and nothing is waited for without a limit.

use std::{
    env,
    ffi::{OsStr, OsString},
    io::{self, Read, Write},
    mem,
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

/// What a program prints beyond this is read, so that it can go on, and dropped. Today's engine takes
/// 256 K characters as JavaScript counts them, and each is at most three bytes.
const MOST_OUTPUT: usize = 3 * 256 * 1024;
/// How long the last of the output may take once the program has ended.
const AFTER_END: Duration = Duration::from_secs(1);
/// How long ending a program may take.
const END_LIMIT: Duration = Duration::from_secs(5);
pub const LOOK_AGAIN: Duration = Duration::from_millis(20);

/// The process ids of what `Run` waits for.
static RUNNING: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// A program of which nothing is seen. Its output goes nowhere unless the caller says otherwise.
pub fn hidden(program: impl AsRef<OsStr>) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    alone(program.as_ref(), CREATE_NO_WINDOW)
}

/// A program that belongs to Windows or macOS, by its whole path. A test can put a script in its place.
pub fn of_system(program: &Path) -> Command {
    #[cfg(feature = "stand-ins")]
    if let Some(command) = crate::stand_ins::of_system(program) {
        return command;
    }
    hidden(program)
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

/// Starts a program that is not to outlive this engine. On Windows it ends also when the engine is
/// killed or crashes; macOS has nothing like it, for today's engine neither.
pub fn start_ours(command: &mut Command) -> io::Result<Child> {
    let program = command.spawn()?;
    #[cfg(windows)]
    crate::native::end_with_this_engine(&program);
    Ok(program)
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
    run(command, limit, MOST_OUTPUT).map_or_else(|_| String::new(), |ended| ended.output)
}

/// As `output_of`, for a caller that has to know how it ended. Output beyond `most` bytes is dropped.
pub fn run(command: &mut Command, limit: Duration, most: usize) -> io::Result<Ended> {
    let run = Run {
        most,
        ..Run::within(limit)
    };
    run.of(command)
}

#[derive(Default)]
pub struct Ended {
    pub output: String,
    /// What it printed on its other stream, standard error.
    #[allow(dead_code)] // Until the first part reads it (docs/PLAN.md section 5).
    pub errors: String,
    /// `None` when it was ended, such as when the time was up.
    pub code: Option<i32>,
    #[allow(dead_code)] // As above.
    pub timed_out: bool,
}

/// Tells what is waited for from another thread that it is not wanted any more.
#[derive(Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

#[allow(dead_code)] // As above.
impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// Is told what came by output and by standard error.
type Watch<'a> = dyn FnMut(&[u8], &[u8]) + 'a;

/// How a program that `hidden` made is run to its end. `Run::within` gives what a caller leaves out.
/// It is ended, with everything it started, when the time is up, when it is cancelled, and when the
/// engine ends. A `.cmd` file needs nothing of its own: Rust starts it with cmd.exe, and refuses what
/// cannot be handed to one safely.
pub struct Run<'a> {
    pub limit: Duration,
    /// Output of a stream beyond so many bytes is dropped.
    pub most: usize,
    /// What the program reads, part by part. It reads the end once the sender is gone; without this,
    /// at once.
    pub input: Option<Receiver<Vec<u8>>>,
    /// One that was cancelled before is not started.
    pub cancel: Cancel,
    /// Is shown both streams from their beginning, each time that there is more, while it runs.
    pub watch: Option<&'a mut Watch<'a>>,
}

impl Run<'_> {
    pub fn within(limit: Duration) -> Self {
        Self {
            limit,
            most: MOST_OUTPUT,
            input: None,
            cancel: Cancel::default(),
            watch: None,
        }
    }

    /// Fails only when the program cannot be started.
    pub fn of(mut self, command: &mut Command) -> io::Result<Ended> {
        if self.cancel.is_cancelled() {
            return Ok(Ended::default());
        }
        if self.input.is_some() {
            command.stdin(Stdio::piped());
        }
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut running = RUNNING.lock().unwrap();
        let mut started = Started(start_ours(command)?);
        let child = &mut started.0;
        running.push(child.id());
        drop(running);
        if let (Some(input), Some(mut pipe)) = (self.input.take(), child.stdin.take()) {
            // One that ended without reading it all has said how it ended.
            thread::spawn(move || input.iter().try_for_each(|part| pipe.write_all(&part)));
        }
        let output = Printed::by(child.stdout.take().expect("piped above"), self.most);
        let errors = Printed::by(child.stderr.take().expect("piped above"), self.most);

        let until = Instant::now() + self.limit;
        let mut seen = 0;
        let (status, timed_out) = loop {
            let status = child.try_wait().ok().flatten();
            if let Some(watch) = &mut self.watch {
                let length = output.length() + errors.length();
                if length > seen {
                    seen = length;
                    watch(&output.so_far(), &errors.so_far());
                }
            }
            let timed_out = Instant::now() >= until;
            if status.is_some() || timed_out || self.cancel.is_cancelled() {
                break (status, status.is_none() && timed_out);
            }
            thread::sleep(LOOK_AGAIN);
        };
        drop(started);
        // A program that it left running can hold the output open for as long as it likes.
        let until = Instant::now() + AFTER_END;
        while !(output.reader.is_finished() && errors.reader.is_finished())
            && Instant::now() < until
        {
            thread::sleep(LOOK_AGAIN);
        }
        let [output, errors] =
            [output, errors].map(|it| String::from_utf8_lossy(&it.so_far()).into_owned());
        Ok(Ended {
            output,
            errors,
            code: status.and_then(|status| status.code()),
            timed_out,
        })
    }
}

/// A program that `Run` started. When this goes, also because `watch` failed, the program has ended.
struct Started(Child);

impl Drop for Started {
    fn drop(&mut self) {
        let Self(child) = self;
        if !matches!(child.try_wait(), Ok(Some(_))) {
            #[cfg(unix)]
            let until = Instant::now() + END_LIMIT;
            end_all(&[child.id()]);
            // On macOS they were only asked to. Whoever holds the login's lock counts on their end.
            let ended = wait(child, END_LIMIT).is_some();
            #[cfg(unix)]
            end_group(child.id(), until);
            if !ended {
                let _ = child.kill();
                wait(child, AFTER_END);
            }
        }
        RUNNING.lock().unwrap().retain(|id| *id != child.id());
    }
}

/// Waits until nothing of a group of processes is left, and ends it by force when this time comes.
#[cfg(unix)]
pub fn end_group(id: u32, until: Instant) {
    let is_told = |signal| {
        let mut kill = hidden("/bin/kill");
        kill.args([signal, "--", &format!("-{id}")]);
        kill.status().is_ok_and(|status| status.success())
    };
    while is_told("-0") {
        if Instant::now() >= until {
            is_told("-KILL");
            return;
        }
        thread::sleep(5 * LOOK_AGAIN);
    }
}

/// One of the two streams, read by a thread of its own so that the program can go on.
struct Printed {
    bytes: Arc<Mutex<Vec<u8>>>,
    reader: JoinHandle<()>,
}

impl Printed {
    fn by(mut pipe: impl Read + Send + 'static, most: usize) -> Self {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let reader = thread::spawn({
            let bytes = bytes.clone();
            move || {
                let mut part = [0; 8 * 1024];
                while let Ok(count @ 1..) = pipe.read(&mut part) {
                    let mut bytes = bytes.lock().unwrap();
                    if bytes.len() < most {
                        bytes.extend_from_slice(&part[..count]);
                    }
                }
            }
        });
        Self { bytes, reader }
    }

    fn length(&self) -> usize {
        self.bytes.lock().unwrap().len()
    }

    fn so_far(&self) -> Vec<u8> {
        self.bytes.lock().unwrap().clone()
    }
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

/// Ends what `Run` still waits for, when the engine is about to end itself. The lock is never
/// given back: whoever waited for one of them stops there, and starts nothing in its place.
pub fn end_running() {
    let running = RUNNING.lock().unwrap();
    if !running.is_empty() {
        end_all(&running);
    }
    mem::forget(running);
}

/// Ends programs that `hidden` made, and everything they started, by their process ids, all at once.
/// The systems' own commands do that, as in `killOwnedProcess` of `src/core/cli.ts`.
pub fn end_all(ids: &[u32]) {
    let mut end = if cfg!(windows) {
        let mut end = hidden("taskkill.exe");
        end.args(["/T", "/F"]);
        for id in ids {
            end.args(["/PID", &id.to_string()]);
        }
        end
    } else {
        let mut end = hidden("/bin/kill");
        end.args(["-TERM", "--"]);
        end.args(ids.iter().map(|id| format!("-{id}")));
        end
    };
    // That it cannot be ended, because it just did by itself, is what was wanted too.
    if let Ok(mut end) = end.spawn() {
        wait(&mut end, END_LIMIT);
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, process::id, sync::mpsc};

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
    fn both_streams_and_the_code_are_told_apart() {
        let mut command = shell(
            "echo printed& echo wrong>&2& exit 3",
            "echo printed; echo wrong >&2; exit 3",
        );
        let ended = Run::within(LONG).of(&mut command).unwrap();
        let printed = [&ended.output, &ended.errors].map(|it| it.trim_end());
        assert_eq!(printed, ["printed", "wrong"]);
        assert_eq!((ended.code, ended.timed_out), (Some(3), false));
        assert!(Run::within(LONG)
            .of(&mut hidden("no-such-program"))
            .is_err());
    }

    #[test]
    fn a_program_reads_what_is_sent_while_it_runs_until_the_sender_is_gone() {
        let (send, input) = mpsc::channel();
        send.send(b"first\n".to_vec()).unwrap();
        let mut send = Some(send);
        let mut command = hidden("node");
        command.args(["-e", "process.stdin.pipe(process.stdout)"]);
        let run = Run {
            input: Some(input),
            watch: Some(&mut |output, _| {
                // As a sign-in: the answer to what it printed. Then there is no more.
                if output.starts_with(b"first") {
                    if let Some(send) = send.take() {
                        send.send(b"second\n".to_vec()).unwrap();
                    }
                }
            }),
            ..Run::within(LONG)
        };
        let ended = run.of(&mut command).unwrap();
        let lines: Vec<_> = ended.output.lines().collect();
        assert_eq!((lines, ended.code), (vec!["first", "second"], Some(0)));
    }

    #[test]
    fn one_that_is_cancelled_ends_at_once_and_is_not_started_after() {
        let cancel = Cancel::default();
        let waits = || {
            shell(
                "echo begun& ping.exe -n 20 127.0.0.1 >nul",
                "echo begun; sleep 20",
            )
        };
        let started = Instant::now();
        let run = Run {
            cancel: cancel.clone(),
            watch: Some(&mut |_, _| cancel.cancel()),
            ..Run::within(LONG)
        };
        let ended = run.of(&mut waits()).unwrap();
        assert_eq!((ended.output.trim_end(), ended.code), ("begun", None));
        assert!(!ended.timed_out);
        assert!(started.elapsed() < Duration::from_secs(10));
        let run = Run {
            cancel,
            ..Run::within(LONG)
        };
        assert_eq!(run.of(&mut waits()).unwrap().output, "");
    }

    /// Whether there is still a program with this id, which it printed itself.
    fn is_there(id: &str) -> bool {
        let look = format!("process.kill({}, 0)", id.trim());
        let mut look_for = hidden("node");
        let looked = Run::within(LONG).of(look_for.args(["-e", &look]));
        looked.unwrap().code == Some(0)
    }

    #[test]
    fn a_program_ends_also_when_the_one_who_watches_it_fails() {
        let mut command = hidden("node");
        command.args([
            "-e",
            "console.log(process.pid); setInterval(() => {}, 1000)",
        ]);
        let (say, said) = mpsc::channel();
        let failed = thread::spawn(move || {
            let run = Run {
                watch: Some(&mut |output, _| {
                    let id = String::from_utf8(output.to_vec()).unwrap();
                    say.send((is_there(&id), id)).unwrap();
                    std::panic::resume_unwind(Box::new("as a bug would"));
                }),
                ..Run::within(LONG)
            };
            run.of(&mut command).is_ok()
        });
        assert!(failed.join().is_err());
        let (was_there, id) = said.recv().unwrap();
        assert!(was_there);
        assert!(!is_there(&id));
        let id = id.trim().parse().unwrap();
        assert!(!RUNNING.lock().unwrap().contains(&id));
    }

    #[cfg(unix)]
    #[test]
    fn one_that_does_not_listen_ends_too() {
        let mut command = shell("", "trap '' TERM; echo $$; while :; do sleep 1; done");
        let ended = Run::within(Duration::from_secs(1))
            .of(&mut command)
            .unwrap();
        assert!(ended.timed_out);
        assert!(!is_there(&ended.output));
    }

    #[cfg(unix)]
    #[test]
    fn what_it_started_ends_too_when_only_that_does_not_listen() {
        let deaf = "(trap '' TERM; while :; do sleep 1; done) > /dev/null 2>&1";
        let mut command = shell("", &format!("{deaf} & echo $!; wait"));
        let ended = Run::within(Duration::from_secs(1))
            .of(&mut command)
            .unwrap();
        assert!(ended.timed_out);
        assert!(!is_there(&ended.output));
    }

    #[cfg(windows)]
    #[test]
    fn a_cmd_file_gets_its_arguments_as_they_are_and_none_that_is_not_safe() {
        let folder = env::temp_dir().join(format!("accountswitch cmd 한글-{}", id()));
        fs::create_dir(&folder).unwrap();
        let script = folder.join("a tool.cmd");
        fs::write(
            &script,
            "@echo off\r\necho \"%~1\" \"%~2\" \"%~3\"\r\nexit /b 4\r\n",
        )
        .unwrap();
        let mut command = hidden(&script);
        command.args(["a b", "%USERNAME%", "x&echo y"]);
        let ended = Run::within(LONG).of(&mut command);
        let mut unsafe_one = hidden(&script);
        unsafe_one.arg("two\r\nlines");
        let refused = Run::within(LONG).of(&mut unsafe_one);
        fs::remove_dir_all(&folder).unwrap();
        let ended = ended.unwrap();
        assert_eq!(ended.output.trim_end(), r#""a b" "%USERNAME%" "x&echo y""#);
        assert_eq!(ended.code, Some(4));
        assert!(refused.is_err());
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
