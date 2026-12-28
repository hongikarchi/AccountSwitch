//! The 설치 tab (SPEC 3), whose work Node does when it is asked for. Still to come (#438);
//! docs/PLAN.md section 5 says what is shared.

use std::{error::Error, path::Path};

use crate::{
    access::NOT_FOUND,
    routes::{Answered, Asked},
};

/// Called once, before the first question. An error ends the engine. What takes long goes into a
/// thread.
pub fn start(_data_folder: &Path) -> Result<(), Box<dyn Error>> {
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
pub fn end() {}

/// `--setup-check`: what today's engine starts itself with (SPEC 3.4).
pub fn answer_check() -> Result<(), Box<dyn Error>> {
    Err("--setup-check is not in this engine yet".into())
}

pub fn answer(asked: &mut Asked) -> Answered {
    match (asked.method, asked.path) {
        (
            "POST",
            "/api/v1/setup/check"
            | "/api/v1/setup/run"
            | "/api/v1/setup/run/skip"
            | "/api/v1/setup/run/retry",
        )
        | ("PUT", "/api/v1/setup/question-news" | "/api/v1/setup/low-usage-notice") => {
            // A body is refused as by today's engine; for the rest there is nothing here yet.
            asked.json()?;
            Err(NOT_FOUND)
        }
        _ => Err(NOT_FOUND),
    }
}

/// Whether Claude Code is missing only because its update stopped midway (SPEC 3.10).
pub fn claude_update_stuck() -> bool {
    false
}

/// Whether the notice about a short account is on (SPEC 3.11).
#[allow(dead_code)] // Until the accounts ask.
pub fn low_usage_notice() -> bool {
    false
}
