//! The steps that run a publisher's own install script (SPEC 3.3, 3.12), as `install-script.ts`: it is
//! saved through the host list, what was saved runs, and it is removed however that ended.

use serde_json::Value;

use super::{
    files,
    step::{clean_up, downloads_folder, judge, Call, Context, Outcome, POWERSHELL},
};
use crate::setup::{check::text, stop::Stop};

pub fn powershell(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let file = save(context, step, "ps1")?;
    let call = Call {
        program: &context.pass.path(POWERSHELL),
        arguments: vec![
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "iex (Get-Content -Raw -Encoding UTF8 -LiteralPath $env:ACCOUNTSWITCH_SCRIPT)",
        ],
        environment: &[("ACCOUNTSWITCH_SCRIPT", &file)],
        ..Call::default()
    };
    run(context, step, &file, "PowerShell", call)
}

pub fn shell(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let file = save(context, step, "sh")?;
    let shell = text(&step["shell"]);
    let variables = step["env"].as_object().into_iter().flatten();
    let variables: Vec<_> = variables
        .map(|(name, value)| (name.as_str(), text(value)))
        .collect();
    let call = Call {
        program: shell,
        arguments: vec![&file],
        folder: Some(&context.pass.home),
        environment: &variables,
        ..Call::default()
    };
    run(context, step, &file, shell, call)
}

fn save(context: &Context, step: &Value, extension: &str) -> Result<String, Stop> {
    let script = context.read(text(&step["url"]))?;
    let name = format!("{}-install.{extension}", context.id());
    let file = downloads_folder().join(name).to_string_lossy().into_owned();
    files::write(&file, &script)?;
    Ok(file)
}

fn run(
    context: &Context,
    step: &Value,
    file: &str,
    shell: &str,
    call: Call,
) -> Result<Outcome, Stop> {
    let label = format!("{shell}: {}", text(&step["url"]));
    let run = || {
        let is_locked = step["insideClaudeLock"] == true;
        let _lock = is_locked.then(|| context.claude_lock()).transpose()?;
        context.exec(&Call {
            label: Some(&label),
            ..call
        })
    };
    let ended = run();
    clean_up(file);
    judge(ended?, &Value::Null)
}
