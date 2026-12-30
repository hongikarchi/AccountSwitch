//! "종료 후에도 데몬 계속 실행" in Paseo's own settings (SPEC 3.3), as `install-paseo.ts` and
//! `paseo-desktop.ts`. Only while Paseo is closed: it keeps its own copy and writes that back.

use serde_json::Value;

use super::{
    files::{self, Untouchable},
    step::{Context, Outcome},
};
use crate::{
    json,
    setup::{check::text, log, stop::Stop},
};

const RUNNING: &str = "Paseo가 켜져 있어서 바꾸지 않았습니다. Paseo의 설정 → 데몬에서 '종료 후에도 데몬 계속 실행'을 켜거나, Paseo를 끈 뒤 다시 시도하세요.";
const NOT_READY: &str = "Paseo를 한 번 켰다가 끄면 설정 파일이 준비됩니다. 그다음 다시 시도하세요.";
const NOT_KNOWN: &str = "Paseo 설정 파일의 모양이 예상과 달라서 그대로 뒀습니다.";
const NOT_READ: &str = "Paseo 설정 파일을 읽거나 쓰지 못해서 그대로 뒀습니다. 다시 시도해 보세요.";

pub fn apply(context: &Context) -> Result<Outcome, Stop> {
    let image = match context.pass.windows {
        true => "Paseo.exe",
        false => "Paseo",
    };
    // Not knowing counts as running.
    match context.is_running(image)? {
        Some(false) => {}
        Some(true) => return Err(Stop::needs_user("PASEO_RUNNING", RUNNING)),
        None => return Err(Stop::needs_user("PASEO_STATE_UNKNOWN", RUNNING)),
    }

    let left_alone = |message: &str| Stop::needs_user("PASEO_SETTINGS_OPEN", message);
    let path = context.pass.path(text(&context.item["check"]["file"]));
    let settings = files::read_for_edit(&path).map_err(|why| {
        left_alone(match why {
            Untouchable::Unreadable => NOT_READ,
            Untouchable::NotText => NOT_KNOWN,
        })
    })?;
    let settings = settings.ok_or_else(|| left_alone(NOT_READY))?;
    if let Some(changed) = turned_on(&settings).map_err(left_alone)? {
        files::write_with_backup(&path, &changed).map_err(|_| left_alone(NOT_READ))?;
        log::line("Paseo: 창을 닫아도 계속 실행하도록 켬");
    }
    Ok(Outcome::ran())
}

/// The file with that one setting on, in Paseo's own format; `None` when it is on already. The error is
/// what the row says about a file that must stay as it is.
fn turned_on(settings: &str) -> Result<Option<String>, &'static str> {
    let mut document = json::parse(settings.as_bytes()).map_err(|_| NOT_KNOWN)?;
    let is_group = |it: Option<&Value>| it.is_none_or(Value::is_object);
    let groups = document.get("settings");
    let daemon = groups.and_then(|it| it.get("daemon"));
    if !document.is_object() || !is_group(groups) || !is_group(daemon) {
        return Err(NOT_KNOWN);
    }
    if daemon.is_some_and(|it| it["keepRunningAfterQuit"] == true) {
        return Ok(None);
    }
    // Paseo puts its default back over a change to a file without this (measured in 0.17.4).
    if document["migrations"]["daemonStopOnQuitDefaultApplied"] != true {
        return Err(NOT_READY);
    }
    document["settings"]["daemon"]["keepRunningAfterQuit"] = true.into();
    Ok(Some(json::pretty(&document) + "\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_that_paseo_has_set_up_gets_the_setting() {
        for (settings, message) in [
            ("{ broken", NOT_KNOWN),
            ("[]", NOT_KNOWN),
            (r#"{"settings":[]}"#, NOT_KNOWN),
            (r#"{"settings":null}"#, NOT_KNOWN),
            (r#"{"settings":{"daemon":1}}"#, NOT_KNOWN),
            (r#"{"version":1}"#, NOT_READY),
            (r#"{"migrations":[]}"#, NOT_READY),
        ] {
            assert_eq!(turned_on(settings), Err(message), "{settings}");
        }
        let on = r#"{"settings":{"daemon":{"keepRunningAfterQuit":true}}}"#;
        assert_eq!(turned_on(on), Ok(None));
        let bare = r#"{"migrations":{"daemonStopOnQuitDefaultApplied":true},"a":1.0}"#;
        let changed = turned_on(bare).unwrap().unwrap();
        assert!(changed.starts_with("{\n  \"migrations\": {\n") && changed.ends_with("}\n"));
        assert_eq!(turned_on(&changed), Ok(None));
    }
}
