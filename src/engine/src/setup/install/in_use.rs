//! An update never runs over a program in use (SPEC 3.13), as `install-in-use.ts`. This looks for one
//! and says what to close; nothing here ever ends a program.

use serde_json::Value;

use super::step::Context;
use crate::{
    json,
    setup::{
        check::{list, text, texts},
        log,
        stop::Stop,
    },
};

const MOST_NAMES: usize = 5;

/// For an app that is replaced only while it is closed.
pub fn stop_if_running(context: &Context, step: &Value) -> Result<(), Stop> {
    match context.is_running(text(&step["image"]))? {
        Some(true) => Err(Stop::needs_user("APP_RUNNING", text(&step["message"]))),
        None if context.item["update"].is_object() => {
            let message = "실행 중인지 확인하지 못해 설치하지 않았습니다. 다시 시도하세요.";
            Err(Stop::needs_user("IN_USE_UNKNOWN", message))
        }
        _ => Ok(()),
    }
}

/// Ends the item while anything uses what the update replaces, or when that is not known.
pub fn stop_if_in_use(context: &Context) -> Result<(), Stop> {
    let not_known = || {
        let message =
            "지금 쓰고 있는지 확인하지 못해서 업데이트하지 않았습니다. 잠시 후 다시 누르세요.";
        Stop::needs_user("IN_USE_UNKNOWN", message)
    };
    let in_use = |names: &[&str]| Err(Stop::needs_user("IN_USE", what_to_do(names)));
    let label = text(&context.item["label"]);
    let watch = &context.item["update"]["inUse"];
    if !context.pass.windows {
        let is_running = context.is_running(text(&watch["names"][0]))?;
        return match is_running.ok_or_else(not_known)? {
            true => in_use(&[label]),
            false => Ok(()),
        };
    }
    let paths: Vec<_> = texts(&watch["paths"])
        .map(|it| context.pass.path(it))
        .collect();
    let names: Vec<_> = texts(&watch["names"]).collect();
    let facts = &context.facts["inUse"];
    let ended = context.powershell(
        text(&facts["look"]),
        "programs in use",
        &[
            ("ACCOUNTSWITCH_PATHS", &paths.join("|")),
            ("ACCOUNTSWITCH_NAMES", &names.join("|")),
        ],
    )?;
    let lines = ended.and_then(|it| lines_in(it.trim()));
    let lines = lines.ok_or_else(not_known)?;
    if lines.is_empty() {
        return Ok(());
    }
    if context.item["check"]["kind"] == "file" {
        return in_use(&[label]);
    }
    let (names, helpers) = what_to_close(facts, &lines);
    let all = [&names[..], &helpers[..]].concat().join(", ");
    log::line(&format!("{}: 쓰는 프로그램 {all}", context.id()));
    in_use(&names)
}

/// What the script prints: for each program in use its name, and those of the ones that started it,
/// innermost first. `None` when that has another form.
fn lines_in(output: &str) -> Option<Vec<Vec<String>>> {
    if output.is_empty() {
        return Some(Vec::new());
    }
    let lines = json::parse(output.as_bytes()).ok()?;
    let line = |line: &Value| {
        let names = line.as_array().filter(|it| !it.is_empty())?.iter();
        names.map(|it| it.as_str().map(str::to_owned)).collect()
    };
    lines.as_array()?.iter().map(line).collect()
}

/// The programs to close: the outermost known one of each line, a terminal last. Then those of lines
/// without one (bash, node, gh), which nobody can close by hand.
fn what_to_close<'a>(facts: &'a Value, lines: &'a [Vec<String>]) -> (Vec<&'a str>, Vec<&'a str>) {
    let (mut names, mut helpers, mut has_terminal) = (Vec::new(), Vec::new(), false);
    let add = |to: &mut Vec<&'a str>, name| {
        if !to.contains(&name) {
            to.push(name);
        }
    };
    for line in lines {
        let lower: Vec<_> = line.iter().map(|it| it.to_lowercase()).collect();
        let is_terminal = |name: &String| list(&facts["terminals"]).iter().any(|it| *it == **name);
        let mut outermost = lower.iter().rev();
        if let Some(name) = outermost.find_map(|it| facts["known"][it].as_str()) {
            add(&mut names, name);
        } else if lower.iter().any(is_terminal) {
            has_terminal = true;
        } else {
            let is_program = lower[0].ends_with(".exe");
            let end = line[0].len() - if is_program { ".exe".len() } else { 0 };
            add(&mut helpers, line[0].get(..end).unwrap_or(&line[0]));
        }
    }
    if has_terminal {
        names.push("터미널");
    }
    (names, helpers)
}

/// What the row says: programs that a person can close. Helpers usually end with them.
fn what_to_do(names: &[&str]) -> String {
    if names.is_empty() {
        return "뒤에서 일하는 프로그램이 아직 쓰고 있어서 업데이트하지 않았습니다. 잠시 후 다시 누르거나, 안 되면 PC를 다시 시작한 뒤 누르세요.".to_owned();
    }
    let shown = names[..names.len().min(MOST_NAMES)].join(", ");
    let more = match names.len().saturating_sub(MOST_NAMES) {
        0 => String::new(),
        more => format!(" 외 {more}개"),
    };
    let paseo = match names.contains(&"Paseo") {
        true => " Paseo는 창만 닫지 말고 완전히 끄세요.",
        false => "",
    };
    format!("지금 쓰이고 있어서 업데이트하지 않았습니다. 다음을 끈 뒤 다시 누르세요: {shown}{more}.{paseo}")
}
