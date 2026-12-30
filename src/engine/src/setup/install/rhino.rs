//! Rhino's settings (SPEC 3.3, 3.8), as `install-rhino.ts`.

use super::{
    files::{self, Untouchable},
    step::{Context, Outcome},
};
use crate::setup::{
    check::{text, Pass},
    log,
    stop::Stop,
};

const NOT_KNOWN: &str = "Rhino 설정 파일의 모양이 예상과 달라서 그대로 뒀습니다.";
const NOT_READ: &str = "Rhino 설정 파일을 읽거나 쓰지 못해서 그대로 뒀습니다. 다시 시도해 보세요.";

pub fn apply(context: &Context) -> Result<Outcome, Stop> {
    // Not knowing counts as running: Rhino would undo the change when it exits.
    let reason = match context.is_running("Rhino.exe")? {
        Some(false) => None,
        Some(true) => Some("RHINO_RUNNING"),
        None => Some("RHINO_STATE_UNKNOWN"),
    };
    if let Some(reason) = reason {
        return Err(Stop::needs_user(reason, "Rhino를 닫고 다시 시도하세요"));
    }
    let file = context
        .pass
        .path(text(&context.item["check"]["settingsFile"]));
    let left_alone = turn_warning_on(&file).err();
    Ok(Outcome {
        failure: left_alone.map(|message| Stop::needs_user("SETTINGS_PARTS_OPEN", message)),
        ..Outcome::ran()
    })
}

/// The warning about a file that another PC has open. Without a settings file Rhino's own default
/// counts, on. The error is what the row says about a file that stays as it is.
fn turn_warning_on(file: &str) -> Result<(), &'static str> {
    let settings = files::read_for_edit(file).map_err(|why| match why {
        Untouchable::Unreadable => NOT_READ,
        Untouchable::NotText => NOT_KNOWN,
    })?;
    let Some(settings) = settings else {
        return Ok(());
    };
    if let Some(changed) = Pass::with_rhino_warning(&settings).ok_or(NOT_KNOWN)? {
        files::write_with_backup(file, &changed).map_err(|_| NOT_READ)?;
        log::line("Rhino 읽기 전용 경고를 켰습니다.");
    }
    Ok(())
}
