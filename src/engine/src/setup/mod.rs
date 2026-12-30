//! The 설치 tab (SPEC 3). What only looks is done here (`check`, ADR-061), and what the page asks at
//! its start or again and again is answered from `computer`. Node installs and turns the switches, in
//! a process that is there only while it is needed (`node`, ADR-059).

mod asked_check;
mod check;
mod computer;
mod downloads;
// Only tests get there as long as Node installs: until every kind of install is here (#443, ADR-062).
#[allow(dead_code)]
mod install;
mod latest;
mod log;
mod node;
#[cfg(feature = "stand-ins")]
mod stand_ins;
mod stop;

use std::{env, error::Error, path::Path, thread};

use serde_json::{json, Value};

use crate::{
    access::{Refused, INVALID_INPUT, NOT_FOUND},
    accounts,
    data_folder::data_folder,
    routes::{Answered, Asked},
    running::Cancel,
};

/// Called once, before the first question. An error ends the engine. What takes long goes into a
/// thread.
pub fn start(data_folder: &Path) -> Result<(), Box<dyn Error>> {
    computer::start(data_folder);
    // A second engine does not get here, so what is there was left by one that went down in a run.
    // One that stays only costs a question when quitting.
    let _ = computer::mark_run(false);
    #[cfg(feature = "stand-ins")]
    stand_ins::hold_login();
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
pub fn end() {
    let check = thread::spawn(asked_check::end);
    let install = thread::spawn(install::end);
    node::end();
    let _ = check.join();
    let _ = install.join();
}

/// `--setup-check`: one check of this computer without the app, printed as a line (SPEC 3.4). The ids
/// after `--without` are left out: `scripts/compare-checks.mjs` starts no Blender.
pub fn answer_check() -> Result<(), Box<dyn Error>> {
    computer::start(&data_folder()?);
    let without: Vec<_> = env::args().skip_while(|it| it != "--without").collect();
    let report =
        check::run(&Cancel::default(), &without).map_err(|why| format!("no report: {why:?}"))?;
    println!("{}", json!({ "report": report }));
    Ok(())
}

pub fn answer(asked: &mut Asked) -> Answered {
    let own = asked.path.strip_prefix("/api/v1/setup").unwrap_or_default();
    #[cfg(feature = "stand-ins")]
    if stand_ins::installs_here() {
        if let Some(answer) = install::answer(own, asked) {
            return answer;
        }
    }
    let body = match (asked.method, own) {
        ("GET", "") => return Ok((200, computer::overview())),
        ("GET", "/run") => return Ok((200, json!({ "run": node::run() }))),
        ("GET", "/question-news") => {
            return Ok((200, json!({ "on": computer::is_on("questionNews") })))
        }
        ("GET", "/low-usage-notice") => return Ok((200, json!({ "on": low_usage_notice() }))),
        ("GET", "/updates") => {
            let fresh = asked.in_query("fresh") == Some("1");
            let updates = check::updates(&node::last_check(), fresh);
            return Ok((200, json!({ "updates": updates })));
        }
        ("GET", "/log") => return Ok((200, json!({ "text": log::tail() }))),
        ("POST", "/check") => return asked_check::answer(record_in(asked.json_if_sent()?)?),
        ("POST", "/cancel") => None,
        ("POST", "/run" | "/run/skip" | "/run/retry")
        | ("PUT", "/question-news" | "/low-usage-notice") => Some(asked.json()?),
        _ => return Err(NOT_FOUND),
    };
    let target = format!("{}?{}", asked.path, asked.query);
    let answer = node::ask(asked.method, &target, body.as_ref())?;
    if (asked.method, own, answer.0) == ("PUT", "/low-usage-notice", 200) {
        accounts::low_usage_turned();
    }
    Ok(answer)
}

/// Whether what a check finds is to be written down, which the page says when the user chose 점검만.
fn record_in(body: Option<Value>) -> Result<bool, Refused> {
    let mut record = false;
    for (name, value) in body.unwrap_or(json!({})).as_object().ok_or(INVALID_INPUT)? {
        record = match value {
            Value::Bool(it) if name == "record" => *it,
            _ => return Err(INVALID_INPUT),
        };
    }
    Ok(record)
}

/// Whether Claude Code is missing only because its update stopped midway (SPEC 3.10).
pub fn claude_update_stuck() -> bool {
    computer::is_claude_stuck()
}

/// Whether the notice about a short account is on (SPEC 3.11).
pub fn low_usage_notice() -> bool {
    computer::is_on("lowUsageNotice")
}
