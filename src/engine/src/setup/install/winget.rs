//! The step that has winget install a program (SPEC 3.3, 3.6).

use serde_json::Value;

use super::step::{judge, Call, Context, Outcome, REBOOT_NOTE, REBOOT_RETRY, REBOOT_SOON};
use crate::setup::{
    check::{text, texts},
    stop::Stop,
};

pub fn install(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let ended = context.exec(&Call {
        program: &context.pass.path(text(&step["program"])),
        arguments: texts(&step["args"]).collect(),
        ..Call::default()
    })?;
    let code = ended.as_ref().ok().and_then(|it| it.code);
    let judged = judge(ended, &step["declinedExitCodes"])?;
    Ok(match code.and_then(|code| stop_of(code as u32)) {
        Some((stop, note)) => Outcome {
            stop: Some(stop),
            note: note.map(str::to_owned),
            ..Outcome::ran()
        },
        None => judged,
    })
}

/// The codes that end the item, since a next step would go around the reason or collide with it (SPEC
/// 3.6), and what is said along when the item is installed all the same. After any other code the next
/// step may try. Values from winget's own list, read 2026-11-06:
/// <https://github.com/microsoft/winget-cli/blob/master/doc/windows/package-manager/winget/returnCodes.md>
fn stop_of(code: u32) -> Option<(Stop, Option<&'static str>)> {
    let restart = |message, note| {
        let stop = Stop::needs_user("WINGET_REBOOT_REQUIRED", message);
        Some((stop, note))
    };
    let stop = match code {
        // UPDATE_NOT_APPLICABLE, INSTALL_ALREADY_INSTALLED, PACKAGE_ALREADY_INSTALLED
        0x8a15_002b | 0x8a15_010d | 0x8a15_0061 => Stop::failed(
            "WINGET_ALREADY_INSTALLED",
            "이미 설치되어 있다고 나오는데 여기서는 제대로 잡히지 않습니다. 로그를 확인해 보세요.",
        ),
        // INSTALL_DOWNGRADE
        0x8a15_010e => Stop::needs_user(
            "WINGET_NEWER_INSTALLED",
            "이미 더 높은 버전이 있어서 그대로 뒀습니다.",
        ),
        // INSTALL_BLOCKED_BY_POLICY, BLOCKED_BY_POLICY: winget itself is off by a group policy
        0x8a15_010f | 0x8a15_003a => Stop::needs_user(
            "WINGET_BLOCKED_BY_POLICY",
            "회사나 학교의 정책이 설치를 막고 있습니다. 관리자에게 문의하세요.",
        ),
        // INSTALL_INSTALL_IN_PROGRESS
        0x8a15_0102 => Stop::failed(
            "WINGET_INSTALL_IN_PROGRESS",
            "다른 설치가 진행 중입니다. 끝난 뒤 다시 시도해 보세요.",
        ),
        // INSTALL_PACKAGE_IN_USE, INSTALL_FILE_IN_USE, INSTALL_PACKAGE_IN_USE_BY_APPLICATION
        0x8a15_0101 | 0x8a15_0103 | 0x8a15_0111 => Stop::failed(
            "WINGET_APP_IN_USE",
            "설치할 프로그램이 지금 쓰이고 있습니다. 닫은 뒤 다시 시도해 보세요.",
        ),
        // INSTALL_DISK_FULL
        0x8a15_0105 => Stop::failed(
            "WINGET_DISK_FULL",
            "디스크 공간이 모자랍니다. 공간을 비운 뒤 다시 시도해 보세요.",
        ),
        // INSTALL_REBOOT_REQUIRED_TO_FINISH, INSTALL_REBOOT_REQUIRED_FOR_INSTALL,
        // INSTALL_REBOOT_INITIATED
        0x8a15_0109 => return restart(REBOOT_RETRY, Some(REBOOT_NOTE)),
        0x8a15_010a => return restart(REBOOT_RETRY, None),
        0x8a15_010b => return restart(REBOOT_SOON, Some(REBOOT_SOON)),
        _ => return None,
    };
    Some((stop, None))
}
