//! The 설치 tab (SPEC 3): `check` looks (ADR-061), `install` installs, updates and turns the switches
//! (ADR-062), and what the page asks at its start or again and again is answered from `computer`.

mod asked_check;
mod check;
mod computer;
mod downloads;
mod install;
mod latest;
mod log;
#[cfg(feature = "stand-ins")]
mod stand_ins;
mod stop;

use std::{env, error::Error, path::Path, thread};

use serde_json::{json, Value};

use crate::{
    access::{Refused, INVALID_INPUT},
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
    install::end();
    let _ = check.join();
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

/// `npm run dev:ai-sync` (SPEC 3.11), when that is what is asked for. What is built to be installed does
/// not have it.
#[cfg(debug_assertions)]
pub fn developer_sync() -> Option<Result<(), Box<dyn Error>>> {
    use install::developer_sync::{run, OPTION};
    let is_asked = env::args().skip(1).any(|it| it == OPTION);
    is_asked.then(|| run(&data_folder()?))
}

pub fn answer(asked: &mut Asked) -> Answered {
    let own = asked.path.strip_prefix("/api/v1/setup").unwrap_or_default();
    let answer = match (asked.method, own) {
        ("GET", "") => computer::overview(),
        ("GET", "/question-news") => json!({ "on": computer::is_on("questionNews") }),
        ("GET", "/low-usage-notice") => json!({ "on": low_usage_notice() }),
        ("GET", "/updates") => {
            let fresh = asked.in_query("fresh") == Some("1");
            json!({ "updates": check::updates(&asked_check::last(), fresh) })
        }
        ("GET", "/log") => json!({ "text": log::tail() }),
        ("POST", "/check") => return asked_check::answer(record_in(asked.json_if_sent()?)?),
        _ => return install::answer(own, asked),
    };
    Ok((200, answer))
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
