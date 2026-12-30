// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
//! Removes connections that AccountSwitch no longer makes (SPEC 3.3), as `retired-mcp.ts`. Everything is
//! saved before the first of it goes.

use super::{
    files,
    step::{Call, Context, Outcome},
};
use crate::{
    javascript::now,
    setup::{
        check::{pc, text},
        computer, log,
        stop::Stop,
    },
};

pub fn remove(context: &Context) -> Result<Outcome, Stop> {
    if !context.replace {
        let message = "정리할 항목을 확인하세요.";
        return Err(Stop::needs_user("REPLACE_NOT_CONFIRMED", message));
    }
    stop_unless_closed(context)?;
    let pass = &context.pass;
    let there = pass.retired();
    let yak = pass.path("%ProgramFiles%\\Rhino 8\\System\\Yak.exe");
    if !there.plugins.is_empty() && !pc::exists(&yak) {
        let message = "Rhino 8 패키지 관리자를 찾지 못했습니다.";
        return Err(Stop::needs_user("YAK_MISSING", message));
    }
    // Each with its name in the backup.
    let launcher = there.launcher.iter().map(|it| (it.as_str(), name_of(it)));
    let scripts = there.scripts.iter().map(|(it, name)| (&**it, &**name));
    let scripts: Vec<_> = launcher.chain(scripts).collect();
    let settings = there.settings.as_ref();
    let settings_file = pass.path(text(&pass.facts["rhinoSettings"]));

    let folder = computer::data_folder().to_string_lossy();
    let folder = pass.join(&[&folder, "backups", &format!("retired-mcp-{}", now())]);
    let back_up = || -> Option<()> {
        files::make_folder(&folder).ok()?;
        for (name, from) in &there.plugins {
            files::copy_tree(from, &pass.join(&[&folder, name])).ok()?;
        }
        for (file, name) in &scripts {
            let to = pass.join(&[&folder, name]);
            files::make_folder(folder_of(&to)).ok()?;
            files::copy(file, &to).ok()?;
        }
        if let Some((before, _)) = settings {
            let current = files::read_for_edit(&settings_file).ok()??;
            (current == *before).then_some(())?;
            let to = pass.join(&[&folder, name_of(&settings_file)]);
            files::copy(&settings_file, &to).ok()?;
        }
        Some(())
    };
    back_up().ok_or_else(|| {
        let message = "백업하지 못해 정리를 중단했습니다. 파일 접근 권한과 여유 공간을 확인하세요.";
        Stop::failed("BACKUP_FAILED", message)
    })?;
    log::line(&format!("이전 연결 백업 폴더 {folder}"));

    stop_unless_closed(context)?;
    for (name, _) in &there.plugins {
        let ended = context.exec(&Call {
            program: &yak,
            arguments: vec!["uninstall", name],
            ..Call::default()
        })?;
        if !ended.is_ok_and(|it| it.code == Some(0)) {
            let message = format!("{name} 플러그인을 지우지 못했습니다. 다시 정리해 주세요.");
            return Err(Stop::failed("YAK_FAILED", message));
        }
        stop_unless_closed(context)?;
    }
    if let Some((before, after)) = settings {
        let current = files::read(&settings_file)?;
        if current.is_none_or(|it| String::from_utf8_lossy(&it) != *before) {
            let message = "Rhino 설정이 바뀌었습니다. 다시 정리해 주세요.";
            return Err(Stop::needs_user("SETTINGS_CHANGED", message));
        }
        files::write(&settings_file, after.as_bytes())?;
    }
    for (file, _) in &scripts {
        files::remove(file)?;
    }
    if let Some(launcher) = &there.launcher {
        files::remove_empty_folder(folder_of(launcher));
    }
    Ok(Outcome {
        note: Some(format!(
            "이전 연결을 지웠습니다. 백업 폴더는 {folder}입니다."
        )),
        ..Outcome::ran()
    })
}

fn stop_unless_closed(context: &Context) -> Result<(), Stop> {
    for image in ["Rhino.exe", "blender.exe"] {
        let (reason, message) = match context.is_running(image)? {
            Some(false) => continue,
            Some(true) => ("APP_RUNNING", "Rhino와 Blender를 닫고 다시 시도하세요."),
            None => (
                "APP_STATE_UNKNOWN",
                "Rhino와 Blender가 닫혔는지 확인하지 못했습니다. 다시 시도하세요.",
            ),
        };
        return Err(Stop::needs_user(reason, message));
    }
    Ok(())
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('\\').map_or("", |(folder, _)| folder)
}

fn name_of(path: &str) -> &str {
    path.rsplit_once('\\').map_or(path, |(_, name)| name)
}
