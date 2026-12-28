//! What a test hands to the setup: its Node engine, and the pretend PC of
//! `tests/helpers/engine/pretend-pc.mjs`, of which this engine sees what it looks at itself.

use std::{fs, path::PathBuf, process::Command, thread, time::Duration};

use serde_json::Value;

use crate::{
    login_lock::hold,
    programs::Provider,
    running::{hidden, LOOK_AGAIN},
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
