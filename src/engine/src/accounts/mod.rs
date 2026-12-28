//! The accounts of Claude Code and Codex CLI: the list, signing in, switching, usage, and auto switch
//! (SPEC 2). Still to come (#441); docs/PLAN.md section 5 says what is shared.

use std::{error::Error, path::Path};

use serde_json::json;

use crate::{
    access::NOT_FOUND,
    programs::Provider,
    routes::{Answered, Asked},
    setup,
};

/// Called once, before the first question. An error ends the engine. What takes long goes into a
/// thread.
pub fn start(_data_folder: &Path) -> Result<(), Box<dyn Error>> {
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
pub fn end() {}

/// `--restore-default-login`: what the uninstaller asks for.
pub fn restore_default_login() -> Result<(), Box<dyn Error>> {
    Err("--restore-default-login is not in this engine yet".into())
}

pub fn answer(asked: &mut Asked) -> Answered {
    match (asked.method, asked.path) {
        // Whether each CLI is there. Whether it is signed in, which today's engine answers without
        // `installed=1`, is still to come.
        ("GET", "/api/v1/providers") if asked.in_query("installed") == Some("1") => {
            let each = Provider::ALL.map(|it| {
                let mut about = json!({ "id": it.id(), "installed": it.program().is_some() });
                if it == Provider::Claude && setup::claude_update_stuck() {
                    about["stuck"] = true.into();
                }
                about
            });
            Ok((200, json!(each)))
        }
        ("POST", "/api/v1/accounts/order") => {
            // A body is refused as by today's engine; for the rest there is nothing here yet.
            asked.json()?;
            Err(NOT_FOUND)
        }
        _ => Err(NOT_FOUND),
    }
}

/// The setup turned the notice about a short account on or off (SPEC 3.11).
#[allow(dead_code)] // Until the setup has the switch.
pub fn low_usage_turned() {}
