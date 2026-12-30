//! The process of the Node engine that installs, there only while it is needed (ADR-059).
//! Lines of JSON go both ways over its input and output; what they say is in
//! `src/server/setup-process.ts`, which is the other side.

use std::{
    collections::BTreeMap,
    env,
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, ChildStdout, Stdio},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::computer;
use crate::{
    access::Refused,
    json,
    login_lock::{hold_unless, LoginLock},
    programs::Provider,
    routes::{conflict, Answered},
    running::{end_all, start_ours, wait, Cancel, LOOK_AGAIN},
};

/// How long nothing is asked before the process may go.
const IDLE: Duration = Duration::from_secs(60);
/// How long the process has to end when the engine does. It takes up to 8 seconds with a run
/// (`STOP_GRACE_MS` in `setup-process.ts`), and the engine waits 9.
const STOP_LIMIT: Duration = Duration::from_millis(8500);
/// How often a process that has the login is asked for a sign of life, and how often in a row it may
/// owe one. Counted, not timed, so that a computer that slept takes nobody for hanging.
const SIGN_OF_LIFE: Duration = Duration::from_secs(20);
const MOST_OWED: u32 = 3;
/// How long it may still be there once its output has ended.
const END_LIMIT: Duration = Duration::from_secs(5);
/// How long the page's last answers may take to reach it once the process is gone.
pub const LAST_ANSWERS: Duration = Duration::from_millis(100);

pub const FAILED: Refused = (500, "INTERNAL_ERROR");

static SETUP: Mutex<Setup> = Mutex::new(Setup {
    node: None,
    came: 0,
    is_ending: false,
    run: Value::Null,
    memory: Value::Null,
});

fn setup() -> MutexGuard<'static, Setup> {
    SETUP.lock().unwrap()
}

struct Setup {
    node: Option<Node>,
    /// The number of the last question.
    came: u64,
    /// The engine ends, and no process is started any more.
    is_ending: bool,
    /// The run as it was last told, or null.
    run: Value,
    /// `SetupMemory` of `service.ts`: goes from one process to the next. `last`, the last check, is
    /// the engine's own.
    memory: Value,
}

struct Node {
    id: u32,
    /// Its input. Once this is gone the input closes, and the process ends.
    input: Sender<String>,
    waiting: BTreeMap<u64, Sender<(u16, Value)>>,
    /// While it has the login of Claude Code to itself (SPEC 3.7).
    lock: Option<LoginLock>,
    /// The process that waits for the lock is gone.
    gone: Cancel,
    /// How many lines it said.
    said: u64,
}

/// Asks the process, which is started when it is not there.
pub fn ask(method: &str, target: &str, body: Option<&Value>) -> Answered {
    let answer = {
        let mut setup = setup();
        if setup.node.is_none() {
            if setup.is_ending {
                return Err(conflict("SETUP_RUN_ACTIVE"));
            }
            setup.start()?;
        }
        setup.put(method, target, body)
    };
    // Without one the process has ended, and why is written down.
    answer.recv().map_err(|_| FAILED)
}

/// The run that goes on, or how the last one ended, or null. Starts nothing.
pub fn run() -> Value {
    let answer = setup().put("GET", "/api/v1/setup/run", None);
    // Without a process, or when it ends just now, it is as it was last told.
    let _ = answer.recv();
    setup().run.clone()
}

pub fn last_check() -> Value {
    setup().memory["last"].clone()
}

/// Keeps a finished check, and with `record` has it written down: by the process while it is there,
/// which writes that file for a run too, else here, where none can start meanwhile (ADR-061).
pub fn keep_check(report: &Value, record: bool) -> Result<(), Refused> {
    let path = env::var_os("PATH").unwrap_or_default();
    // With the PATH that it found, which the process may have from before.
    let check = json!({ "report": report, "record": record, "path": path.to_string_lossy() });
    loop {
        let answer = {
            let mut setup = setup();
            setup.memory["last"] = report.clone();
            if setup.node.is_none() {
                let written = if record {
                    computer::record(report)
                } else {
                    Ok(())
                };
                return written.map_err(|error| {
                    eprintln!("The setup check was not written down: {error}");
                    FAILED
                });
            }
            setup.put("KEEP", "", Some(&check))
        };
        match answer.recv() {
            Ok((200, _)) => return Ok(()),
            Ok(_) => return Err(FAILED),
            // It has ended, and is gone.
            Err(_) => {}
        }
    }
}

/// Whether a run is not over: its phase, as `SetupRunner.active`.
pub fn is_active(run: &Value) -> bool {
    matches!(run["phase"].as_str(), Some("running" | "waiting"))
}

/// Lets the process stop as today's engine does, and waits for it. It still answers meanwhile.
pub fn end() {
    {
        let mut setup = setup();
        setup.is_ending = true;
        let Some(node) = &setup.node else { return };
        node.tell(&json!({ "stop": true }));
    }
    let until = Instant::now() + STOP_LIMIT;
    let still_there = || setup().node.as_ref().map(|node| node.id);
    while let Some(id) = still_there() {
        if Instant::now() >= until {
            return end_all(&[id]);
        }
        thread::sleep(LOOK_AGAIN);
    }
    thread::sleep(LAST_ANSWERS);
}

impl Setup {
    fn start(&mut self) -> Result<(), Refused> {
        let mut command = computer::node_engine();
        command
            .arg("--setup")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        let mut process = start_ours(&mut command).map_err(|error| {
            eprintln!("The setup process did not start: {error}");
            FAILED
        })?;
        let id = process.id();
        let input = process.stdin.take().expect("piped above");
        let output = process.stdout.take().expect("piped above");
        let (tell, lines) = mpsc::channel();
        let node = Node {
            id,
            input: tell,
            waiting: BTreeMap::new(),
            lock: None,
            gone: Cancel::default(),
            said: 0,
        };
        node.tell(&json!({ "start": self.memory }));
        self.node = Some(node);
        thread::spawn(move || write(id, input, &lines));
        thread::spawn(move || {
            read(id, output);
            ended(id, process);
        });
        Ok(())
    }

    /// Without a process nothing answers, which the receiver sees at once.
    fn put(&mut self, method: &str, target: &str, body: Option<&Value>) -> Receiver<(u16, Value)> {
        let (answer, answered) = mpsc::channel();
        self.came += 1;
        if let Some(node) = &mut self.node {
            node.waiting.insert(self.came, answer);
            let mut line = json!({ "ask": self.came, "method": method, "target": target });
            if let Some(body) = body {
                line["body"] = body.clone();
            }
            node.tell(&line);
        }
        answered
    }

    fn current(&mut self, id: u32) -> Option<&mut Node> {
        self.node.as_mut().filter(|node| node.id == id)
    }

    /// Takes in a line that the process said.
    fn hear(&mut self, id: u32, mut line: Value) {
        let Some(node) = self.current(id) else { return };
        node.said += 1;
        if let Some(path) = line["path"].as_str() {
            // As today's engine takes it over from a check or a run: what they installed is found.
            env::set_var("PATH", path);
        }
        match line["lock"].as_bool() {
            Some(true) => lend(id, node.gone.clone()),
            Some(false) => node.lock = None,
            None => {}
        }
        let Some(number) = line["answer"].as_u64() else {
            return;
        };
        let question = node.waiting.remove(&number);
        let is_asked = !node.waiting.is_empty();
        if let Some(answer) = question {
            let status = line["status"].as_u64().unwrap_or_default() as u16;
            let body = line["body"].take();
            if let Some(run) = body.get("run") {
                self.keep(run.clone());
            }
            // Whoever asked may have gone.
            let _ = answer.send((status, body));
        } else {
            // The answer to `rest`.
            let is_free = node.lock.is_none();
            self.keep(line["run"].take());
            let last = self.memory["last"].take();
            self.memory = line["memory"].take();
            self.memory["last"] = last;
            if is_free && !is_asked && number == self.came && !is_active(&self.run) {
                self.node = None;
            }
        }
    }

    /// A process that had no run yet says null, which is not how the last one ended.
    fn keep(&mut self, run: Value) {
        if !run.is_null() {
            self.run = run;
        }
    }

    /// Asks what is to outlive the process, which it answers at once. When nobody asked for a while,
    /// the answer decides whether it goes.
    fn rest(&mut self, id: u32) {
        self.came += 1;
        let number = self.came;
        if let Some(node) = self.current(id) {
            node.tell(&json!({ "rest": number }));
        }
    }
}

impl Node {
    fn tell(&self, line: &Value) {
        // `readline` of Node ends a line at these two as well.
        let line = json::compact(line)
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029");
        // One that has ended is seen where its output is read.
        let _ = self.input.send(line + "\n");
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        self.gone.cancel();
    }
}

fn write(id: u32, mut input: ChildStdin, lines: &Receiver<String>) {
    let idle = IDLE;
    #[cfg(feature = "stand-ins")]
    let idle = super::stand_ins::idle().unwrap_or(idle);
    loop {
        match lines.recv_timeout(idle) {
            Ok(line) => {
                if input.write_all(line.as_bytes()).is_err() {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => setup().rest(id),
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Hears the process until its output ends, or says something that is no answer.
fn read(id: u32, output: ChildStdout) {
    let mut output = BufReader::new(output);
    let mut line = Vec::new();
    while output.read_until(b'\n', &mut line).is_ok_and(|it| it > 0) {
        let Ok(said) = json::parse(&line) else { return };
        setup().hear(id, said);
        line.clear();
    }
}

/// Gives the process the login of Claude Code once its turn comes.
fn lend(id: u32, gone: Cancel) {
    thread::spawn(move || {
        let lock = hold_unless(Provider::Claude, &gone);
        // One that has ended meanwhile gets nothing, and the lock is free again.
        if let Some(node) = setup().current(id) {
            node.lock = lock;
            node.tell(&json!({ "locked": true }));
        }
        end_hanging(id);
    });
}

/// Ends the process when it hangs while it has the login, which nothing else would give back. The
/// commands it waits for do not keep it from answering, and have time limits of their own.
fn end_hanging(id: u32) {
    let pause = SIGN_OF_LIFE;
    #[cfg(feature = "stand-ins")]
    let pause = super::stand_ins::sign_of_life().unwrap_or(pause);
    let mut owed = 0;
    while owed < MOST_OWED {
        let said = |setup: &mut Setup| {
            let node = setup.current(id).filter(|node| node.lock.is_some());
            node.map(|node| node.said)
        };
        let Some(before) = said(&mut setup()) else {
            return;
        };
        setup().rest(id);
        thread::sleep(pause);
        let Some(now) = said(&mut setup()) else {
            return;
        };
        owed = if now == before { owed + 1 } else { 0 };
    }
    eprintln!("The setup process hangs while it has the login of Claude Code, and is ended");
    end_all(&[id]);
}

/// The process has ended, or is about to: as it was told, or it failed. Then what waits for it is
/// told so, and nothing is begun again.
fn ended(id: u32, mut process: Child) {
    let has_failed = {
        let mut setup = setup();
        setup.current(id).is_some() && !setup.is_ending
    };
    // On macOS its commands go on without it. The login is theirs until they are gone.
    if cfg!(unix) && has_failed {
        end_all(&[id]);
    }
    let mut status = wait(&mut process, END_LIMIT);
    if status.is_none() {
        end_all(&[id]);
        status = wait(&mut process, END_LIMIT);
    }
    #[cfg(unix)]
    if has_failed {
        crate::running::end_group(id, Instant::now() + END_LIMIT);
    }
    let mut setup = setup();
    if setup.current(id).is_none() {
        return;
    }
    if has_failed {
        let how = status.map_or("did not end".into(), |it| it.to_string());
        eprintln!("The setup process ended by itself: {how}");
        if is_active(&setup.run) {
            setup.run = Value::Null;
        }
        computer::no_run();
    }
    setup.node = None;
}
