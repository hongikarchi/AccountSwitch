//! The steps that download an installer and run it: one whose version and hash the catalog names, or the
//! newest one with the hash that its publisher states (SPEC 3.3).

use serde_json::Value;

use super::step::{clean_up, judge, Call, Context, Outcome};
use crate::setup::{
    check::{pc, text, texts, versions},
    stop::Stop,
};

pub fn install(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    download_and_run(context, step, text(&step["url"]), text(&step["sha256"]))
}

pub fn install_latest(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let installed = versions::plain(text(&context.precheck["foundVersion"]));
    let major = installed.as_deref().and_then(|it| it.split('.').next());
    let major = major.filter(|_| step["sameMajor"] == true);
    let latest = context.latest(&step["source"], major)?;
    let is_app = context.item["check"]["kind"] == "file";
    if is_app && context.precheck["status"] == "installed" && !context.is_newer(&latest.version) {
        let message = "배포 버전이 바뀌었습니다. 다시 확인하세요.";
        return Err(Stop::failed("LATEST_UNKNOWN", message));
    }
    download_and_run(context, step, &latest.url, &latest.sha256)
}

fn download_and_run(
    context: &Context,
    step: &Value,
    url: &str,
    sha256: &str,
) -> Result<Outcome, Stop> {
    let file = context.download(url)?;
    let outcome = run(context, step, &file, sha256);
    clean_up(&file);
    outcome
}

fn run(context: &Context, step: &Value, file: &str, sha256: &str) -> Result<Outcome, Stop> {
    let fill = |it| if it == "<file>" { file } else { it };
    let msiexec = context.pass.path("%SystemRoot%\\System32\\msiexec.exe");
    let program = match text(&step["program"]) {
        "msiexec" => msiexec.as_str(),
        other => fill(other),
    };
    context.before_installer()?;
    context.verify(file, sha256)?;
    let (spec, before) = (&context.item["check"], context.precheck);
    if spec["kind"] == "file" && !spec["version"].is_null() {
        let app = context.pass.path(text(&spec["path"]));
        let was_there = before["status"] == "installed";
        let version = context.pass.app_version(&app, &spec["version"]);
        if pc::exists(&app) != was_there || version.as_deref() != before["foundVersion"].as_str() {
            let message = "설치 상태가 바뀌었습니다. 다시 확인하세요.";
            return Err(Stop::needs_user("APP_CHANGED", message));
        }
    }
    let ended = context.exec(&Call {
        program,
        arguments: texts(&step["args"]).map(fill).collect(),
        ..Call::default()
    })?;
    judge(ended, &step["declinedExitCodes"])
}
