//! Python, its packages and uv, which has them (SPEC 3.3, 3.12), as the steps of `install-steps.ts` and
//! `install-mac.ts`.

use serde_json::{json, Value};

use super::step::{self, judge, Call, Context, Outcome};
use crate::setup::{
    check::{list, text, texts},
    stop::Stop,
};

const UV_FIRST: &str = "uv를 찾지 못했습니다. 먼저 설치하세요.";

fn python_missing() -> Stop {
    let message = "Python을 찾지 못했습니다. 먼저 설치하세요.";
    Stop::failed("PYTHON_MISSING", message)
}

/// Only what the check found missing, so that nothing the user has is replaced by a newer one.
fn packages<'a>(context: &'a Context, step: &'a Value) -> impl Iterator<Item = &'a str> {
    let missing = &context.precheck["missingPackages"];
    let is_none_named = missing.is_null() || *missing == json!([]);
    texts(if is_none_named {
        &step["packages"]
    } else {
        missing
    })
}

/// Microsoft's C++ runtime, by the first step after which its file is there (SPEC 3.3). Only the file
/// says so: "a newer one is there" has an exit code of its own. Gives what to say along when the item is
/// installed.
fn bring_runtime(context: &Context, steps: &Value) -> Result<Option<String>, Stop> {
    for step in list(steps) {
        context.go_on()?;
        let outcome = step::run(context, step)?;
        if context.pass.has_runtime(&context.item["check"]) {
            return Ok(outcome.note);
        }
        if let Some(stop) = outcome.stop {
            return Err(stop);
        }
    }
    let message = "Microsoft C++ 지원 파일을 설치하지 못했습니다. 로그를 확인해 보세요.";
    Err(Stop::failed("RUNTIME_FAILED", message))
}

pub fn pip(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let folders = &context.item["check"]["knownFolders"];
    let launcher = context.pass.find(text(&step["launcher"]), folders, None);
    let launcher = launcher.ok_or_else(python_missing)?;
    let mut note = None;
    if !context.pass.has_runtime(&context.item["check"]) {
        note = bring_runtime(context, &step["runtime"])?;
        if list(&context.precheck["missingPackages"]).is_empty() {
            return Ok(Outcome {
                note,
                ..Outcome::ran()
            });
        }
        context.go_on()?;
    }
    let version = format!("-{}", text(&step["python"]));
    let mut arguments = vec![version.as_str(), "-m", "pip", "--disable-pip-version-check"];
    arguments.extend(["--no-input", "install"]);
    arguments.extend(packages(context, step));
    let ended = context.exec(&Call {
        program: &launcher.file,
        arguments,
        ..Call::default()
    })?;
    let judged = judge(ended, &Value::Null)?;
    Ok(Outcome { note, ..judged })
}

/// uv, on PATH or in the folders of the step. Without it the item ends with this message.
fn uv(context: &Context, step: &Value, missing: &str) -> Result<String, Stop> {
    let uv = context.pass.find("uv", &step["folders"], None);
    uv.map(|it| it.file)
        .ok_or_else(|| Stop::failed("UV_MISSING", missing))
}

/// Python without the package that only an administrator installs: uv's own build.
pub fn uv_python(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let ended = context.exec(&Call {
        program: &uv(context, step, UV_FIRST)?,
        arguments: vec!["python", "install", text(&step["version"])],
        folder: Some(&context.pass.home),
        ..Call::default()
    })?;
    judge(ended, &Value::Null)
}

/// The packages go in through uv: a Python of uv or Homebrew refuses a plain `pip install` (PEP 668),
/// and may have no pip.
pub fn uv_pip(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let uv = uv(context, step, UV_FIRST)?;
    let (program, folders) = (text(&step["program"]), &step["folders"]);
    let python = context.pass.find(program, folders, None);
    let python = python.ok_or_else(python_missing)?.file;
    let mut arguments = vec!["pip", "install", "--python", &python];
    arguments.push("--break-system-packages");
    arguments.extend(packages(context, step));
    let ended = context.exec(&Call {
        program: &uv,
        arguments,
        folder: Some(&context.pass.home),
        ..Call::default()
    })?;
    judge(ended, &Value::Null)
}

/// uv replaces itself, which works while it runs; its install script does not (SPEC 3.13).
pub fn uv_self_update(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let ended = context.exec(&Call {
        program: &uv(context, step, "uv를 찾지 못했습니다.")?,
        arguments: vec!["self", "update"],
        ..Call::default()
    })?;
    judge(ended, &Value::Null)
}
