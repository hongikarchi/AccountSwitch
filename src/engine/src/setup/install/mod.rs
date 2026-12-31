//! Installing and updating (SPEC 3.3 to 3.13), as `runner.ts` and the `install-*.ts` do it: `run` is
//! the run with its items, `step` what the steps share, and each kind of step has a file.

pub mod ai_settings;
mod backups;
mod claude;
mod content;
#[cfg(debug_assertions)]
pub mod developer_sync;
mod files;
mod in_use;
mod installer;
mod mac;
mod npm;
mod paseo;
mod python;
mod retired_mcp;
mod rhino;
mod run;
mod script;
mod shared_mcp;
mod step;
pub mod switches;
mod window_control;
mod windows;
mod winget;

use std::{
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use serde_json::{json, Value};

use self::{
    run::{limit, Run, Wanted},
    switches::Switch,
};
use super::{
    check::{list, text},
    computer,
};
use crate::{
    access::{Refused, INVALID_INPUT, NOT_FOUND},
    accounts,
    routes::{conflict, texts, Answered, Asked},
};

/// How long the current command may go on when the engine ends, and how long the run has after that to
/// be over. Together less than the 9 seconds that a part of the engine has (`main.rs`).
const STOP_GRACE: Duration = Duration::from_secs(6);
const STOP_MARGIN: Duration = Duration::from_secs(2);

/// The run that goes on, or the last one; and whether the engine ends, and with it every run.
static LAST: Mutex<(Option<Arc<Run>>, bool)> = Mutex::new((None, false));

fn last() -> Option<Arc<Run>> {
    LAST.lock().unwrap().0.clone()
}

/// Whether a run goes on, or waits for the user.
pub fn is_active() -> bool {
    last().is_some_and(|run| run.is_active())
}

/// `path` is what follows `/api/v1/setup`.
pub fn answer(path: &str, asked: &mut Asked) -> Answered {
    let run = match (asked.method, path) {
        ("GET", "/run") => last().map(|run| run.progress()).unwrap_or_default(),
        ("POST", "/run") => start(&asked.json()?)?,
        ("POST", "/run/skip") => decide(&asked.json()?, Run::skip)?,
        ("POST", "/run/retry") => decide(&asked.json()?, Run::retry)?,
        ("POST", "/cancel") => {
            let cancelled = last().and_then(|run| run.cancel());
            cancelled.ok_or(conflict("SETUP_RUN_NOT_ACTIVE"))?
        }
        ("PUT", "/question-news") => return turn(Switch::QuestionNews, &asked.json()?),
        ("PUT", "/low-usage-notice") => {
            let turned = turn(Switch::LowUsageNotice, &asked.json()?)?;
            accounts::low_usage_turned();
            return Ok(turned);
        }
        _ => return Err(NOT_FOUND),
    };
    Ok((200, json!({ "run": run })))
}

/// Stops the run that goes on, and waits for it no longer than the engine can (SPEC 3.4).
pub fn end() {
    let run = {
        let mut last = LAST.lock().unwrap();
        last.1 = true;
        last.0.clone()
    };
    if let Some(run) = run {
        let grace = limit("stopGraceMs", STOP_GRACE);
        run.stop(grace);
        run.wait(grace + STOP_MARGIN);
        // One that is still not over is cut off with the engine; the next one removes what stays.
        let _ = computer::mark_run(false);
    }
}

fn start(input: &Value) -> Result<Value, Refused> {
    let wanted = wanted(input)?;
    let mut last = LAST.lock().unwrap();
    if last.1 {
        return Err(conflict("SETUP_RUN_ACTIVE"));
    }
    let platform = computer::platform();
    if platform != "win32" && platform != "darwin" {
        return Err(conflict("UNSUPPORTED_PLATFORM"));
    }
    let catalog = catalog_of(&platform);
    if !fits(&wanted, &catalog) {
        return Err(INVALID_INPUT);
    }
    if last.0.as_ref().is_some_and(|run| run.is_active()) {
        return Err(conflict("SETUP_RUN_ACTIVE"));
    }
    // A test installs nothing on the computer that it runs on.
    #[cfg(feature = "stand-ins")]
    if !super::stand_ins::has_files() {
        return Err(crate::access::FAILED);
    }
    let run = Arc::new(Run::new(wanted, catalog));
    last.0 = Some(run.clone());
    // As it is before the first item begins.
    let progress = run.progress();
    thread::spawn(move || run.drive());
    Ok(progress)
}

/// The user's press of one of the two switches.
fn turn(switch: Switch, input: &Value) -> Answered {
    let fields = input.as_object().filter(|it| it.len() == 1);
    let on = fields.and_then(|it| it.get("on")?.as_bool());
    let on = on.ok_or(INVALID_INPUT)?;
    if on {
        switches::can_turn_on(switch)?;
    }
    // Held meanwhile, so that no run begins, which may write the same files.
    let last = LAST.lock().unwrap();
    if last.1 || last.0.as_ref().is_some_and(|run| run.is_active()) {
        return Err(conflict("SETUP_RUN_ACTIVE"));
    }
    let on = switches::turn(switch, on)?;
    Ok((200, json!({ "on": on })))
}

/// What the user says about an item that failed.
fn decide(input: &Value, how: fn(&Run, &str) -> Option<Value>) -> Result<Value, Refused> {
    let [id] = texts(input, ["item"])?;
    a_name(id)?;
    let run = last();
    let is_known = || {
        let is_in_run = run.as_ref().is_some_and(|run| run.result_of(id).is_some());
        is_in_run || catalog_of("win32").iter().any(|it| it["id"] == id)
    };
    let decided = run.as_ref().and_then(|run| how(run, id));
    decided.ok_or_else(|| match is_known() {
        true => conflict("SETUP_RUN_NOT_WAITING"),
        false => INVALID_INPUT,
    })
}

fn catalog_of(platform: &str) -> Vec<Value> {
    let items = computer::catalog(&mut computer::facts(), platform)["items"].take();
    list(&items).to_vec()
}

fn a_name(text: &str) -> Result<String, Refused> {
    match text.encode_utf16().count() {
        1..=100 => Ok(text.to_owned()),
        _ => Err(INVALID_INPUT),
    }
}

/// The form of a request; whether its items make sense is for `fits`.
fn wanted(input: &Value) -> Result<Wanted, Refused> {
    let names = |value: &Value| {
        let names = value.as_array().filter(|it| it.len() <= 100);
        let names = names.ok_or(INVALID_INPUT)?.iter();
        let names = names.map(|it| a_name(it.as_str().ok_or(INVALID_INPUT)?));
        names.collect::<Result<Vec<_>, _>>()
    };
    let mut wanted = Wanted {
        items: Vec::new(),
        mode: String::new(),
        replace: Vec::new(),
        is_update: false,
    };
    for (name, value) in input.as_object().ok_or(INVALID_INPUT)? {
        match (name.as_str(), value) {
            ("items", _) => wanted.items = names(value)?,
            ("mode", Value::String(mode)) if matches!(mode.as_str(), "check" | "auto") => {
                wanted.mode.clone_from(mode);
            }
            ("replace", _) => wanted.replace = names(value)?,
            ("update", Value::Bool(is_update)) => wanted.is_update = *is_update,
            _ => return Err(INVALID_INPUT),
        }
    }
    match wanted.items.is_empty() || wanted.mode.is_empty() {
        true => Err(INVALID_INPUT),
        false => Ok(wanted),
    }
}

/// Whether the catalog lets these items go together.
fn fits(wanted: &Wanted, catalog: &[Value]) -> bool {
    let item = |id: &String| catalog.iter().find(|it| it["id"] == **id);
    let kind = |id| item(id).map_or("", |it| text(&it["check"]["kind"]));
    let is_alone = |id| matches!(kind(id), "window-control" | "retired-mcp");
    let may_replace = |id| {
        let kind = kind(id);
        let removes = matches!(kind, "shared-mcp" | "retired-mcp" | "window-control");
        removes && wanted.items.contains(id)
    };
    let has_update = |id| item(id).is_some_and(|it| it["update"].is_object());
    wanted.items.iter().all(|id| item(id).is_some())
        && (wanted.items.len() == 1 || !wanted.items.iter().any(is_alone))
        && wanted.replace.iter().all(may_replace)
        // An update is for what has one, and replaces no connections (SPEC 3.13).
        && (!wanted.is_update || wanted.replace.is_empty() && wanted.items.iter().all(has_update))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_run_starts_once_the_engine_ends() {
        // An item that nobody has, so that this can never install anything.
        let run = || start(&json!({ "items": ["none"], "mode": "auto" })).unwrap_err();
        assert_eq!(run(), INVALID_INPUT);
        end();
        assert_eq!(run(), conflict("SETUP_RUN_ACTIVE"));
    }

    #[test]
    fn a_request_has_exactly_the_form_that_the_page_sends() {
        let is_right = |input: Value| wanted(&input).is_ok();
        assert!(is_right(json!({ "items": ["git"], "mode": "auto" })));
        let all = json!({ "items": ["git"], "mode": "check", "replace": [], "update": true });
        assert!(is_right(all));
        for wrong in [
            json!([]),
            json!({ "items": ["git"] }),
            json!({ "items": [], "mode": "auto" }),
            json!({ "items": [""], "mode": "auto" }),
            json!({ "items": ["x".repeat(101)], "mode": "auto" }),
            json!({ "items": vec!["git"; 101], "mode": "auto" }),
            json!({ "items": "git", "mode": "auto" }),
            json!({ "items": ["git"], "mode": "other" }),
            json!({ "items": ["git"], "mode": "auto", "update": 1 }),
            json!({ "items": ["git"], "mode": "auto", "replace": null }),
            json!({ "items": ["git"], "mode": "auto", "more": 1 }),
        ] {
            assert!(!is_right(wrong.clone()), "{wrong}");
        }
    }
}
