//! The 설치 tab (SPEC 3). Node does its work, in a process that is there only while it is needed
//! (`node`); what the page asks at its start or again and again is answered from `computer`
//! (ADR-059).

mod check;
mod computer;
mod node;
#[cfg(feature = "stand-ins")]
mod stand_ins;

use std::{env, error::Error, path::Path};

use serde_json::json;

use crate::{
    access::NOT_FOUND,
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
    computer::no_run();
    #[cfg(feature = "stand-ins")]
    stand_ins::hold_login();
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
pub fn end() {
    node::end();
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
    let body = match (asked.method, own) {
        ("GET", "") => return Ok((200, computer::overview())),
        ("GET", "/run") => return Ok((200, json!({ "run": node::run() }))),
        ("GET", "/question-news") => {
            return Ok((200, json!({ "on": computer::is_on("questionNews") })))
        }
        ("GET", "/low-usage-notice") => return Ok((200, json!({ "on": low_usage_notice() }))),
        ("GET", "/updates" | "/log") | ("POST", "/cancel") => None,
        ("POST", "/check") => asked.json_if_sent()?,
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

/// Whether Claude Code is missing only because its update stopped midway (SPEC 3.10).
pub fn claude_update_stuck() -> bool {
    computer::is_claude_stuck()
}

/// Whether the notice about a short account is on (SPEC 3.11).
pub fn low_usage_notice() -> bool {
    computer::is_on("lowUsageNotice")
}
