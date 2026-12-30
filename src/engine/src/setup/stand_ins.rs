//! What a test hands to the setup: its Node engine, and the pretend PC of
//! `tests/helpers/engine/pretend-pc.mjs`, of which this engine sees what it looks at itself.

use std::{
    cell::RefCell,
    fs,
    io::{self, BufRead, BufReader, ErrorKind, Write},
    net::TcpStream,
    path::PathBuf,
    process::Command,
    thread,
    time::Duration,
};

use base64::{prelude::BASE64_STANDARD, Engine};
use serde_json::{json, Value};

use super::check::Request;
use crate::{
    json,
    login_lock::hold,
    programs::{PaseoCli, Provider, PASEO_AS_NODE},
    running::{hidden, is_one_of, Cancel, Ended, LOOK_AGAIN},
    stand_ins::given,
};

/// The script that Node runs as the engine beside this one.
pub fn node_engine() -> Option<Command> {
    let given = given();
    let mut command = hidden(given["node"].as_str()?);
    command.arg(given["nodeEngine"].as_str()?);
    Some(command)
}

/// How long nothing is asked before the process may go.
pub fn idle() -> Option<Duration> {
    given()["setupIdle"].as_u64().map(Duration::from_millis)
}

/// How often a process that has the login is asked for a sign of life.
pub fn sign_of_life() -> Option<Duration> {
    given()["setupSign"].as_u64().map(Duration::from_millis)
}

/// Has the login of Claude Code to itself, as a switch of an account does, while the file that the
/// test names is there; the same name with `.held` says that it has it.
pub fn hold_login() {
    let given = given();
    let Some(file) = given["claudeLogin"].as_str().map(PathBuf::from) else {
        return;
    };
    thread::spawn(move || loop {
        if file.exists() {
            let _lock = hold(Provider::Claude);
            let held = file.with_extension("held");
            let _ = fs::write(&held, "");
            while file.exists() {
                thread::sleep(LOOK_AGAIN);
            }
            let _ = fs::remove_file(held);
        }
        thread::sleep(LOOK_AGAIN);
    });
}

pub fn pc() -> Option<Value> {
    Some(given()["pc"].take()).filter(Value::is_object)
}

/// A computer that answers in the test's own process (`tests/helpers/engine/pc-answers.mjs`): each
/// question is a line, and so is its answer.
struct Asked(BufReader<TcpStream>);

impl Asked {
    /// `None` when the test brought no such computer.
    fn new() -> Option<Self> {
        let port = pc()?["port"].as_u64()? as u16;
        let line = TcpStream::connect(("127.0.0.1", port)).expect("the test listens");
        Some(Self(BufReader::new(line)))
    }

    /// A question that fails in the test fails here too.
    fn ask(&mut self, question: &Value) -> Value {
        self.ask_until(question, &Cancel::default())
    }

    /// The same, and once it is cancelled the test hears so. When that ends it is up to the test.
    fn ask_until(&mut self, question: &Value, cancel: &Cancel) -> Value {
        writeln!(self.0.get_mut(), "{question}").expect("the test listens");
        let line = self.0.get_ref();
        line.set_read_timeout(Some(LOOK_AGAIN)).expect("not zero");
        let mut answer = Vec::new();
        let mut is_told = false;
        while let Err(error) = self.0.read_until(b'\n', &mut answer) {
            let waits = matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut);
            assert!(waits, "the test answers: {error}");
            if cancel.is_cancelled() && !is_told {
                writeln!(self.0.get_mut(), r#"{{"ask":"stop"}}"#).expect("the test listens");
                is_told = true;
            }
        }
        let mut answer = json::parse(&answer).expect("made by JSON.stringify");
        assert!(answer["failed"].is_null(), "{answer}");
        answer["answer"].take()
    }
}

/// What the test's computer says. Each thread has a line of its own, so that none waits for another.
pub fn ask(question: Value) -> Option<Value> {
    ask_until(question, &Cancel::default())
}

fn ask_until(question: Value, cancel: &Cancel) -> Option<Value> {
    thread_local!(static OWN: RefCell<Option<Asked>> = const { RefCell::new(None) });
    OWN.with_borrow_mut(|own| {
        if own.is_none() {
            *own = Asked::new();
        }
        Some(own.as_mut()?.ask_until(&question, cancel))
    })
}

/// Has the test do something with its files: one of `InstallFiles`. `None` when it has none, and so
/// the real ones count.
pub fn file(name: &str, arguments: &[&str]) -> Option<io::Result<Value>> {
    if !installs_here() {
        return None;
    }
    let mut done = ask(json!({ "ask": "file", "name": name, "args": arguments }))?;
    Some(match done["code"].as_str() {
        Some("ENOENT") => Err(ErrorKind::NotFound.into()),
        Some(other) => Err(io::Error::other(other.to_owned())),
        None => Ok(done["value"].take()),
    })
}

/// Whether installs run in this engine, which so far only a test asks for (ADR-062). It has files of
/// its own then, which stand for the real ones.
pub fn installs_here() -> bool {
    pc().is_some_and(|pc| pc["installsHere"] == true)
}

/// The time here as `native::local_time` says it, for a test that has one of its own.
pub fn local_time() -> Option<String> {
    pc()?["localTime"].as_str().map(str::to_owned)
}

pub fn bytes(answer: &Value) -> Option<Vec<u8>> {
    BASE64_STANDARD.decode(answer.as_str()?).ok()
}

pub fn text_of(bytes: &[u8]) -> String {
    BASE64_STANDARD.encode(bytes)
}

pub fn paseo_cli(answer: &Value) -> Option<PaseoCli> {
    let before = answer["before"].as_array()?.iter();
    Some(PaseoCli {
        program: answer["program"].as_str()?.into(),
        before: before.filter_map(|it| Some(it.as_str()?.into())).collect(),
        environment: if answer["asNode"] == true {
            PASEO_AS_NODE
        } else {
            &[]
        },
    })
}

/// Has the test run a command, with the `environment` of its computer but not what is `foreign`.
pub fn run(
    request: &Request,
    mut environment: Value,
    foreign: &[&str],
    cancel: &Cancel,
) -> io::Result<Ended> {
    if let Some(environment) = environment.as_object_mut() {
        environment.retain(|name, _| !is_one_of(name, foreign));
    }
    for (name, value) in request.environment {
        environment[name] = (*value).into();
    }
    let question = json!({
        "ask": "run",
        "program": request.program,
        "args": request.arguments,
        "timeoutMs": request.limit.as_millis() as u64,
        "cwd": request.folder,
        "env": environment,
    });
    let ended = ask_until(question, cancel).expect("it was asked before");
    let text = |name: &str| ended[name].as_str().unwrap_or_default().to_owned();
    match ended["spawnError"].as_str() {
        Some("ENOENT") => return Err(ErrorKind::NotFound.into()),
        Some(other) => return Err(io::Error::other(other.to_owned())),
        None => {}
    }
    Ok(Ended {
        output: text("stdout"),
        errors: text("stderr"),
        code: ended["code"].as_i64().map(|code| code as i32),
        timed_out: ended["timedOut"] == true,
    })
}

/// A number that a test gives in place of the usual one.
pub fn number(name: &str) -> Option<u64> {
    pc()?[name].as_u64()
}

pub fn limit(name: &str) -> Option<Duration> {
    number(name).map(Duration::from_millis)
}

/// The lock of an account switch on the test's computer, until this is dropped. `None` when it has
/// none, and so the engine's own counts.
pub struct Lock(Asked);

pub fn lock() -> Option<Lock> {
    let mut line = Asked::new()?;
    (line.ask(&json!({ "ask": "lock" })) == true).then(|| Lock(line))
}

impl Drop for Lock {
    fn drop(&mut self) {
        self.0.ask(&json!({ "ask": "unlock" }));
    }
}
