//! Claude Code after an update that stopped midway (SPEC 3.10), and its plugins (SPEC 3.7), as
//! `install-steps.ts`.

use serde_json::Value;

use super::{
    files,
    step::{clean_up, Call, Context, Outcome},
};
use crate::{
    json,
    programs::Provider,
    setup::{
        check::{pc, text},
        log,
        stop::Stop,
    },
};

/// Puts the build that such an update downloaded where the program belongs. Nothing is downloaded.
pub fn restore(context: &Context) -> Result<Outcome, Stop> {
    let Some(stuck) = context.pass.stuck_claude() else {
        return Ok(Outcome::default());
    };
    let version = &stuck.version;
    log::line(&format!(
        "claude: 업데이트가 중간에 멈췄습니다. 받아 둔 새 버전({version})을 제자리에 넣습니다."
    ));
    // The next step, the install script, may still try.
    let failed = || {
        let message = "받아 둔 새 버전으로 고치지 못했습니다. 로그를 확인해 보세요.";
        Ok(Outcome {
            failure: Some(Stop::failed("RESTORE_FAILED", message)),
            ..Outcome::default()
        })
    };
    let random = getrandom::u32().expect("random numbers of the system");
    let copy = format!("{}.restore-{random:08x}", stuck.target);
    let mut placed = files::copy(&stuck.build, &copy);
    if placed.is_ok() {
        // Another updater or installer may have put one there meanwhile: that one stays.
        if pc::exists(&stuck.target) {
            clean_up(&copy);
            return Ok(Outcome::ran());
        }
        placed = files::rename(&copy, &stuck.target);
    }
    if let Err(error) = placed {
        log::line(&format!("claude: 넣기 실패 ({})", log::code_of(&error)));
        clean_up(&copy);
        return failed();
    }
    let answer = context.exec(&Call {
        program: &stuck.target,
        arguments: vec!["--version"],
        ..Call::default()
    })?;
    if !answer.is_ok_and(|it| it.code == Some(0)) {
        clean_up(&stuck.target);
        return failed();
    }
    // A running Claude Code holds its own .old file; that one cannot go and stays, logged.
    for file in &stuck.left_over {
        clean_up(file);
    }
    Ok(Outcome {
        note: Some(format!("받아 둔 새 버전({version})으로 고쳤습니다.")),
        ..Outcome::ran()
    })
}

/// Claude Code registers both the marketplace and the plugin itself, for the user.
pub fn plugin(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let program = pc::program(Provider::Claude)
        .ok_or_else(|| Stop::failed("CLAUDE_MISSING", "Claude Code를 먼저 설치하세요."))?;
    let (plugin, repo) = (text(&step["plugin"]), text(&step["repo"]));
    // It writes `~/.claude.json`, so never during an account switch.
    let _lock = context.claude_lock()?;
    let listed = ask(context, &program, plugin, &["marketplace", "list"])?;
    let marketplaces = marketplaces_in(&listed)
        .ok_or_else(|| Stop::failed("PLUGIN_SOURCE", "설치 출처를 확인하지 못했습니다."))?;
    let name = plugin.split('@').nth(1).unwrap_or_default();
    match marketplaces.iter().find(|it| it["name"] == name) {
        None => {
            let add = ["marketplace", "add", repo, "--scope", "user"];
            ask(context, &program, plugin, &add)?;
        }
        Some(it) if it["source"] == "github" && it["repo"] == repo => {}
        Some(_) => {
            let message = format!("Claude Code에서 {name}의 설치 출처를 확인하세요.");
            return Err(Stop::needs_user("PLUGIN_SOURCE", message));
        }
    }
    let install = ["install", plugin, "--scope", "user"];
    ask(context, &program, plugin, &install)?;
    Ok(Outcome {
        note: step["note"].as_str().map(str::to_owned),
        ..Outcome::ran()
    })
}

/// Runs `claude plugin …` and gives what it printed. What the plugin wants to run is the user's to
/// allow: this never passes `--yes` or `--accept-command`, also not on another try.
fn ask(context: &Context, program: &str, plugin: &str, arguments: &[&str]) -> Result<String, Stop> {
    context.go_on()?;
    let ended = context.exec(&Call {
        program,
        arguments: [&["plugin"], arguments, &["--json"]].concat(),
        folder: Some(&context.pass.home),
        quiet: true,
        ..Call::default()
    })?;
    let ended = ended.unwrap_or_default();
    if ended.code == Some(0) {
        return Ok(ended.output);
    }
    let asks = ["shownCommand", "--accept-command", "--yes"];
    if asks
        .iter()
        .any(|it| ended.output.contains(it) || ended.errors.contains(it))
    {
        return Err(Stop::needs_user(
            "PLUGIN_COMMAND",
            format!(
                "Claude Code에서 /plugin을 열고 {plugin}의 실행 명령을 확인한 뒤 직접 설치하세요."
            ),
        ));
    }
    let message = "Claude Code에서 설치하지 못했습니다.";
    Err(Stop::failed("PLUGIN_FAILED", message))
}

/// `None` when the list has another form.
fn marketplaces_in(listed: &str) -> Option<Vec<Value>> {
    let Value::Array(all) = json::parse(listed.as_bytes()).ok()? else {
        return None;
    };
    let is_known = |it: &Value| {
        it["name"].is_string()
            && it["source"].is_string()
            && it.get("repo").is_none_or(Value::is_string)
    };
    all.iter().all(is_known).then_some(all)
}
