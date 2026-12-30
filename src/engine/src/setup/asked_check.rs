//! The check that the page asks for (SPEC 3.4): one at a time, and whoever asks while it runs gets
//! the same answer.

use std::{
    sync::{Arc, LazyLock, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

use serde_json::Value;

use super::{
    check::{self, NoReport},
    node::{self, FAILED, LAST_ANSWERS},
};
use crate::{
    access::Refused,
    routes::{conflict, Answered},
    running::{Cancel, LOOK_AGAIN},
};

/// How long the commands of a check have to end when the engine does.
const STOP_LIMIT: Duration = Duration::from_secs(5);

/// The answer of the check that runs, for all who wait for it.
type Running = Arc<OnceLock<Result<Value, Refused>>>;
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
/// The engine ends, and with it every check.
static STOPPED: LazyLock<Cancel> = LazyLock::new(Cancel::default);

/// Checks everything. With `record` what was found also goes into `setup-state.json`.
pub fn answer(record: bool) -> Answered {
    let running = RUNNING.lock().unwrap().get_or_insert_default().clone();
    let report = running.get_or_init(|| {
        let report = check::run(&STOPPED, &[]);
        // Who asks from now on gets a new one.
        *RUNNING.lock().unwrap() = None;
        report.map_err(|why| match why {
            NoReport::Stopped => conflict("SETUP_CHECK_STOPPED"),
            NoReport::TookTooLong => {
                eprintln!("The setup check did not answer in time");
                FAILED
            }
        })
    });
    let report = report.clone()?;
    node::keep_check(&report, record && report["supported"] == true)?;
    Ok((200, report))
}

/// Stops the check that runs, and waits until its commands are gone and who waits has the answer.
pub fn end() {
    STOPPED.cancel();
    let until = Instant::now() + STOP_LIMIT;
    let is_running = || RUNNING.lock().unwrap().is_some();
    if !is_running() {
        return;
    }
    while is_running() && Instant::now() < until {
        thread::sleep(LOOK_AGAIN);
    }
    thread::sleep(LAST_ANSWERS);
}
