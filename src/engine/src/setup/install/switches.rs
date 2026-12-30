//! Our hook handlers in Claude Code's settings.json, always beside the user's own, and the two switches
//! that put them in and take them out again (SPEC 3.11, ADR-045, ADR-048), as `own-hooks.ts` and
//! `hook-switch.ts`. What the handlers run is the script of a skill; nothing here sends anything.

use serde_json::{json, Map, Value};

use super::{ai_settings::Choices, backups, files};
use crate::{
    access::Refused,
    javascript::lines,
    json,
    routes::conflict,
    running::Cancel,
    setup::{
        check::{self, list, text, versions, Pass},
        computer,
        node::FAILED,
    },
};

const BYTE_ORDER_MARK: &str = "\u{feff}";
/// `JSON.stringify` takes no more of an indentation.
const MOST_INDENT: usize = 10;
const UNREADABLE: &str = "HOOKS_SETTINGS_UNREADABLE";

#[derive(Clone, Copy, PartialEq)]
pub enum Switch {
    /// Waiting questions.
    QuestionNews,
    /// The notice about an account that runs short.
    LowUsageNotice,
}
use Switch::{LowUsageNotice, QuestionNews};

impl Switch {
    fn facts(self) -> Value {
        let name = match self {
            QuestionNews => "questionNews",
            LowUsageNotice => "lowUsageNotice",
        };
        computer::facts()["switches"][name].take()
    }

    /// The lists that turning on had to make in the file, which go again once they are empty.
    fn made(self, choices: &Choices) -> Vec<String> {
        match (self, &choices.news_made) {
            (QuestionNews, Some(made)) => check::texts(made).map(str::to_owned).collect(),
            (QuestionNews, None) => Vec::new(),
            (LowUsageNotice, _) => ["hooks", "UserPromptSubmit"].map(str::to_owned).into(),
        }
    }
}

/// Whether this computer has what the switch needs before it may be turned on.
pub fn can_turn_on(switch: Switch) -> Result<(), Refused> {
    let platform = computer::platform();
    let mut facts = computer::facts();
    match switch {
        QuestionNews => {
            let items = computer::catalog(&mut facts, &platform)["items"].take();
            let claude = list(&items).iter().filter(|it| it["id"] == "claude");
            let found = check::again(claude.cloned().collect(), false);
            let found = found.first().and_then(|it| it["foundVersion"].as_str());
            let facts = switch.facts();
            // An older one opens a dialog at its start about an event that it does not know.
            match found.is_some_and(|it| !versions::is_newer(text(&facts["claude"]), it)) {
                true => Ok(()),
                false => Err(conflict("QUESTION_NEWS_CLAUDE_OLD")),
            }
        }
        LowUsageNotice => {
            let pass = Pass::of(Vec::new(), &mut facts, &platform, &Cancel::default());
            match pass.can_run_hooks() {
                true => Ok(()),
                false => Err(conflict("HOOKS_NODE_MISSING")),
            }
        }
    }
}

/// The user's press of the switch. Gives how it is afterwards. No run may write the same files
/// meanwhile, which is up to who calls this.
pub fn turn(switch: Switch, on: bool) -> Result<bool, Refused> {
    let ours = switch.facts();
    let mut facts = computer::facts();
    let platform = computer::platform();
    let pass = Pass::of(Vec::new(), &mut facts, &platform, &Cancel::default());
    let path = pass.join(&[&pass.home, ".claude", "settings.json"]);
    let script = pass.hook_script(&ours);
    let is_missing = |path: &str| files::read(path).map(|it| it.is_none());
    if on && is_missing(&script).map_err(|_| FAILED)? {
        return Err(conflict("HOOKS_NOT_INSTALLED"));
    }
    let choices = Choices::saved().map_err(|_| FAILED)?;
    let folder = backups::folder_of(&pass, text(&ours["name"]));
    // A running Claude Code may write the file too, so it is read again just before the write.
    for _ in 0..3 {
        let bytes = read(&path)?;
        let mut settings = settings_in(bytes.as_deref(), &ours)?;
        let is_there = computer::has_hooks(&settings, &script);
        let mut made = Vec::new();
        if on || is_there {
            let fields = settings.as_object_mut().expect("settings_in looked");
            if is_there {
                without_hooks(fields, &script, &switch.made(&choices));
            }
            if on {
                made = with_hooks(fields, &script, &ours);
            }
            if let Some(bytes) = &bytes {
                let backup = pass.join(&[&folder, "claude", "settings.json"]);
                files::write(&backup, bytes).map_err(|_| FAILED)?;
            }
            if read(&path)? != bytes {
                continue;
            }
            let text = like(bytes.as_deref(), &settings);
            files::write(&path, text.as_bytes()).map_err(|_| FAILED)?;
        }
        let mut kept = choices.clone();
        match switch {
            QuestionNews => kept.news_made = on.then(|| json!(made)),
            LowUsageNotice => kept.is_notice_off = !on,
        }
        if kept.text() != choices.text() {
            kept.save().map_err(|_| FAILED)?;
        }
        backups::remove_old(&pass, text(&ours["name"]), &folder);
        let now = read(&path).and_then(|it| settings_in(it.as_deref(), &ours));
        return Ok(now.is_ok_and(|it| computer::has_hooks(&it, &script)));
    }
    Err(conflict("HOOKS_SETTINGS_BUSY"))
}

fn read(path: &str) -> Result<Option<Vec<u8>>, Refused> {
    files::read(path).map_err(|_| conflict(UNREADABLE))
}

/// The settings of a file, where no file is no settings. An error when they have a form that we do not
/// know.
fn settings_in(bytes: Option<&[u8]>, ours: &Value) -> Result<Value, Refused> {
    let settings = bytes.map_or(Some(json!({})), parse);
    let is_known = |it: &Value| it.is_object() && computer::takes_hooks(it, &ours["events"]);
    settings.filter(is_known).ok_or(conflict(UNREADABLE))
}

/// A JSON file that a person may have written; nothing when it is no JSON or no clean UTF-8, which would
/// not come out the same after a change.
pub fn parse(bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes).ok()?;
    let text = text.strip_prefix(BYTE_ORDER_MARK).unwrap_or(text);
    json::parse(text.as_bytes()).ok()
}

/// JSON for the place of `bytes`, with the indentation, the line ends and the byte order mark of those.
pub fn like(bytes: Option<&[u8]>, value: &Value) -> String {
    let source = String::from_utf8_lossy(bytes.unwrap_or_default());
    let mut indents = lines(&source).filter_map(|line| {
        let rest = line.trim_start_matches([' ', '\t']);
        let indent = &line[..line.len() - rest.len()];
        (!indent.is_empty() && rest.starts_with('"')).then_some(indent)
    });
    let indent = indents.next().unwrap_or("  ");
    let indent = &indent[..indent.len().min(MOST_INDENT)];
    let end = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut text = String::new();
    if source.starts_with(BYTE_ORDER_MARK) {
        text += BYTE_ORDER_MARK;
    }
    // A text in JSON has no line end of its own, so each line begins with two spaces for each level.
    for line in json::pretty(value).split('\n') {
        let rest = line.trim_start_matches(' ');
        text += &indent.repeat((line.len() - rest.len()) / 2);
        text += rest;
        text += end;
    }
    text
}

/// Adds our handlers after whatever is there. Gives the names of the lists that this had to make.
pub fn with_hooks(settings: &mut Map<String, Value>, script: &str, ours: &Value) -> Vec<String> {
    let mut made = Vec::new();
    let mut child = |of: &mut Map<String, Value>, name: &str, empty: Value| {
        if !of.contains_key(name) {
            made.push(name.to_owned());
        }
        if of.get(name).is_none_or(Value::is_null) {
            of.insert(name.to_owned(), empty);
        }
    };
    child(settings, "hooks", json!({}));
    let hooks = settings["hooks"].as_object_mut().expect("takes_hooks");
    for own in list(&ours["hooks"]) {
        let event = text(&own["event"]);
        child(hooks, event, json!([]));
        let mut handler = json!({ "type": "command", "command": "node", "args": [script] });
        for (name, value) in own["handler"].as_object().into_iter().flatten() {
            handler[name] = value.clone();
        }
        let mut group = own["group"].clone();
        group["hooks"] = json!([handler]);
        let groups = hooks[event].as_array_mut().expect("takes_hooks");
        groups.push(group);
    }
    made
}

/// Takes our handlers out, and the lists named in `made` once they are empty.
fn without_hooks(settings: &mut Map<String, Value>, script: &str, made: &[String]) {
    let is_made = |name: &str| made.iter().any(|it| it == name);
    let hooks = settings["hooks"].as_object_mut().expect("has_hooks");
    for groups in hooks.values_mut().filter_map(Value::as_array_mut) {
        groups.retain_mut(|group| {
            let Some(handlers) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            let count = handlers.len();
            handlers.retain(|handler| {
                let alone = json!({ "hooks": { "": [{ "hooks": [handler] }] } });
                !computer::has_hooks(&alone, script)
            });
            handlers.len() == count || !handlers.is_empty()
        });
    }
    hooks.retain(|event, groups| !is_made(event) || *groups != json!([]));
    if hooks.is_empty() && is_made("hooks") {
        settings.shift_remove("hooks");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_keeps_the_form_that_its_user_gave_it() {
        let value = json!({ "a": { "b": "  \"\n" }, "c": [] });
        let written = |source: &str| like(Some(source.as_bytes()), &value);
        let plain = "{\n  \"a\": {\n    \"b\": \"  \\\"\\n\"\n  },\n  \"c\": []\n}\n";
        assert_eq!(like(None, &value), plain);
        assert_eq!(written("{\"a\":1}"), plain);
        let three = "{\n   \"a\": {\n      \"b\": \"  \\\"\\n\"\n   },\n   \"c\": []\n}\n";
        assert_eq!(written("{\n\n   \"a\": 1 }"), three);
        assert_eq!(
            written("\u{feff}{\r\n\t\"a\": 1\r\n}"),
            "\u{feff}{\r\n\t\"a\": {\r\n\t\t\"b\": \"  \\\"\\n\"\r\n\t},\r\n\t\"c\": []\r\n}\r\n"
        );
    }
}
