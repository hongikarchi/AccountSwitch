// Cleanup for versions before 0.3.28, shipped in v0.3.28 on 2026-12-14; remove after 2027-06-14 (PLAN 4).
//! The connections that earlier versions wrote for every project, in `~/.claude.json` and in
//! `~/.codex/config.toml` (SPEC 3.3, ADR-033, `shared-mcp.ts`). They are known by their whole content:
//! an entry with anything more, less or different is the user's.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

use regex_lite::Regex;
use serde_json::{json, Map, Value};

use super::{
    error, is, list,
    paths::{drive, is_absolute, join, normal},
    pc, text, texts, timeout, Pass,
};
use crate::{json, programs::Provider};

/// How long the files of the projects may take.
const PROJECTS: Duration = Duration::from_secs(5);
/// How many folders the message names.
const SHOWN: usize = 5;

/// A project whose own file names one of our servers without a command or address: without the entry
/// for every project Codex CLI does not open there.
pub struct Leaning {
    folder: String,
    names: Vec<String>,
}

impl Pass {
    pub(super) fn shared_mcp(&self) -> Value {
        let mut names: Vec<String> = Vec::new();
        let mut projects = Vec::new();
        let has_claude = pc::program(Provider::Claude).is_some();
        if has_claude {
            let config = {
                // So that no account switch writes the file meanwhile (SPEC 3.7).
                let Some(_lock) = pc::lock(&self.cancel) else {
                    return timeout("계정 전환이 끝나지 않아 확인하지 못했습니다.");
                };
                pc::read(&self.join(&[&self.home, ".claude.json"]))
            };
            if let Some(config) = config {
                let Some(found) = self.shared_in_claude(&config) else {
                    return error("Claude Code 설정 파일을 읽지 못했습니다.");
                };
                names.extend(found.into_iter().map(|(name, _)| name));
            }
        }
        if pc::program(Provider::Codex).is_some() {
            let file = self.join(&[&self.home, ".codex", "config.toml"]);
            if let Some(config) = pc::text(&file) {
                let removable;
                (removable, projects) = self.shared_in_codex(&config, &file);
                names.extend(removable.into_iter().map(|(name, _)| name));
            }
        }
        if names.is_empty() && projects.is_empty() {
            return is("installed");
        }
        let mut message = Vec::new();
        if !projects.is_empty() {
            message.push(self.leaning_message(&projects, has_claude));
        }
        if !names.is_empty() {
            let programs = self.names_of_programs(&names);
            message.push(format!("{programs}의 이전 공통 연결을 지웁니다."));
        }
        let mut outcome = json!({ "status": "version-mismatch", "message": message.join(" ") });
        if names.is_empty() {
            outcome["projectsFirst"] = true.into();
        }
        outcome
    }

    /// Every form that a released version wrote, by the name of the connection.
    fn written(&self) -> &Map<String, Value> {
        let written = self.facts["sharedMcp"]["written"].as_object();
        written.expect("made by JSON.stringify")
    }

    fn is_written(&self, name: &str, server: &Value) -> bool {
        let none = Map::new();
        let environment = |it: &Value| it["env"].as_object().unwrap_or(&none).clone();
        let is_same = |form: &Value| {
            let (own, theirs) = (list(&form["args"]), list(&server["args"]));
            server.get("command") == form.get("command")
                && server.get("url") == form.get("url")
                && environment(server) == environment(form)
                && own.len() == theirs.len()
                && texts(&form["args"]).zip(theirs).all(|(own, theirs)| {
                    if own.contains('%') {
                        normal(text(theirs)) == normal(&self.path(own))
                    } else {
                        theirs == own
                    }
                })
        };
        list(&self.written()[name]).iter().any(is_same)
    }

    /// Our entries in Claude Code's file, by name. `None`: it cannot be understood. Nothing of the
    /// user's leaves this.
    pub fn shared_in_claude(&self, config: &[u8]) -> Option<Map<String, Value>> {
        let config = json::parse(config.strip_prefix(b"\xef\xbb\xbf").unwrap_or(config)).ok()?;
        let servers = config.as_object()?.get("mcpServers");
        let own = |name: &String| {
            let server = servers?.get(name)?;
            let is_ours = has_known_form(server) && self.is_written(name, server);
            is_ours.then(|| (name.clone(), server.clone()))
        };
        Some(self.written().keys().filter_map(own).collect())
    }

    /// The entries of Codex CLI's file that can go, by name and with their text, and the projects that
    /// lean on one, which then stays. They are told too when the entry is gone already, but not when it
    /// is the user's own.
    pub fn shared_in_codex(
        &self,
        config: &str,
        file: &str,
    ) -> (Vec<(String, String)>, Vec<Leaning>) {
        let own = |name: &String| Some((name.clone(), self.in_toml(config, name)?));
        let mut ours: Vec<_> = self.written().keys().filter_map(own).collect();
        let is_ours = |name: &String| ours.iter().any(|(ours, _)| ours == name);
        let (_, whole) = self.named_in(config);
        let file_of = |folder: &str| join(true, &[folder, ".codex", "config.toml"]);
        let mut folders = projects_of(config);
        // The home folder can be a project too; its file is this one.
        folders.retain(|folder| normal(&file_of(folder)) != normal(file));
        let limit = PROJECTS;
        #[cfg(feature = "stand-ins")]
        let limit = super::super::stand_ins::limit("projectsMs").unwrap_or(limit);
        let configs = read_within(limit, folders.iter().map(|it| file_of(it)), pc::read_later);
        let leans = |folder: String| {
            let (named, own) = self.named_in(configs.get(&file_of(&folder))?);
            let needs =
                |name: &String| !own.contains(name) && (is_ours(name) || !whole.contains(name));
            let names: Vec<_> = named.into_iter().filter(needs).collect();
            (!names.is_empty()).then_some(Leaning { folder, names })
        };
        let projects: Vec<_> = folders.into_iter().filter_map(leans).collect();
        let is_needed = |name: &String| projects.iter().any(|it| it.names.contains(name));
        ours.retain(|(name, _)| !is_needed(name));
        (ours, projects)
    }

    /// The tables of this name as text, when they are what an earlier version wrote. Not a whole reader
    /// of TOML: a line that is not expected makes the entry the user's.
    fn in_toml(&self, config: &str, name: &str) -> Option<String> {
        let header = Regex::new(r"^\s*\[([^\[\]]+)\]\s*$").expect("tests try it");
        let entry = Regex::new(r"^\s*([\w-]+)\s*=\s*(.+?)\s*$").expect("tests try it");
        let own = format!("mcp_servers.{name}");
        let mut server = json!({});
        let mut table = "";
        let mut own_text = String::new();
        for line in lines(config) {
            let heads = header.captures(line).map(|it| {
                it[1].replace(|it: char| it.is_whitespace() || it == '"' || it == '\'', "")
            });
            match heads.as_deref().map(|it| it.strip_prefix(&own)) {
                Some(Some("")) => table = "server",
                Some(Some(".env")) => table = "env",
                // A table under it, such as the tools that the user allowed, is something they set.
                Some(Some(more)) if more.starts_with('.') => return None,
                _ if line.trim_start().starts_with('[') => table = "",
                _ => {}
            }
            let line = line.trim();
            if table.is_empty() || line.is_empty() || line.starts_with('#') {
                continue;
            }
            own_text += line;
            own_text.push('\n');
            if heads.is_some() {
                continue;
            }
            let entry = entry.captures(line)?;
            let (key, value) = (&entry[1], &entry[2]);
            let read = if key == "args" {
                toml_list(value).map(Value::from)
            } else {
                toml_text(value)
                    .filter(|it| !it.is_empty())
                    .map(Value::from)
            };
            let read = read?;
            match (table, key) {
                ("env", _) => server["env"][key] = read,
                (_, "command" | "url" | "args") => server[key] = read,
                _ => return None,
            }
        }
        (!own_text.is_empty() && self.is_written(name, &server)).then_some(own_text)
    }

    /// Which of our names a file of Codex CLI speaks of, and which of them have a command or address.
    fn named_in(&self, config: &str) -> (BTreeSet<String>, BTreeSet<String>) {
        let inline = Regex::new(r"\b(command|url)\s*=").expect("tests try it");
        let (mut named, mut whole) = (BTreeSet::new(), BTreeSet::new());
        for (path, value) in toml_paths(config) {
            let [top, name, key @ ..] = &path[..] else {
                continue;
            };
            if top != "mcp_servers" || !self.written().contains_key(name) {
                continue;
            }
            named.insert(name.clone());
            let is_whole = match key.first().map_or("", String::as_str) {
                "" => inline.is_match(&value),
                key => matches!(key, "command" | "url"),
            };
            if is_whole {
                whole.insert(name.clone());
            }
        }
        (named, whole)
    }

    pub fn names_of_programs(&self, names: &[String]) -> String {
        self.in_order("programs", names)
    }

    /// The names as the user knows them, in the order that they are written in.
    fn in_order(&self, words: &str, names: &[String]) -> String {
        let words = self.facts["sharedMcp"][words].as_object();
        let words = words
            .into_iter()
            .flatten()
            .filter(|(name, _)| names.contains(name));
        words
            .map(|(_, word)| text(word))
            .collect::<Vec<_>>()
            .join("·")
    }

    /// Codex CLI may not open in these, so the words go to Claude Code, or to another folder.
    fn leaning_message(&self, projects: &[Leaning], has_claude: bool) -> String {
        let folders = projects.iter().map(|it| it.folder.as_str()).take(SHOWN);
        let mut folders = folders.collect::<Vec<_>>().join(", ");
        if projects.len() > SHOWN {
            folders += &format!(" 외 {}곳", projects.len() - SHOWN);
        }
        let names: Vec<_> = projects.iter().flat_map(|it| it.names.clone()).collect();
        let programs = self.in_order("spoken", &names);
        let who = if has_claude {
            "그 프로젝트의 Claude Code에서"
        } else {
            "다른 폴더의 Codex에서 폴더 이름과 함께"
        };
        format!(
            "공통 연결이 없으면 Codex CLI가 열리지 않는 프로젝트가 있습니다: {folders}. \
             {who} \"{programs} 이전 MCP 연결을 지워 주세요\"라고 하세요."
        )
    }
}

/// Whether an entry holds only what the forms hold, in the types that they have.
fn has_known_form(server: &Value) -> bool {
    let Some(entry) = server.as_object() else {
        return false;
    };
    let kind = if entry.contains_key("url") {
        "http"
    } else {
        "stdio"
    };
    entry.iter().all(|(name, value)| match name.as_str() {
        "type" => value == kind,
        "args" => value
            .as_array()
            .is_some_and(|it| it.iter().all(Value::is_string)),
        "env" => value
            .as_object()
            .is_some_and(|it| it.values().all(Value::is_string)),
        "command" | "url" => true,
        _ => false,
    })
}

fn lines(config: &str) -> impl Iterator<Item = &str> {
    let config = config.strip_prefix('\u{feff}').unwrap_or(config);
    config
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
}

/// A text of TOML as Codex writes one: `"…"` with JSON's escapes, or `'…'` as it stands.
fn toml_text(value: &str) -> Option<String> {
    let plain = value
        .strip_prefix('\'')
        .and_then(|it| it.strip_suffix('\''));
    if let Some(plain) = plain.filter(|it| !it.contains('\'')) {
        return Some(plain.to_owned());
    }
    json::parse(value.as_bytes())
        .ok()?
        .as_str()
        .map(str::to_owned)
}

const QUOTED: &str = r#""(?:[^"\\]|\\.)*"|'[^']*'"#;

fn toml_list(value: &str) -> Option<Vec<String>> {
    let inner = value.strip_prefix('[')?.strip_suffix(']')?;
    let quoted = Regex::new(QUOTED).expect("tests try it");
    let between = quoted.replace_all(inner, "");
    if between.contains(|it: char| !it.is_whitespace() && it != ',') {
        return None;
    }
    quoted
        .find_iter(inner)
        .map(|it| toml_text(it.as_str()))
        .collect()
}

/// Each header and each `key = value` of a TOML text, with its whole path of keys.
fn toml_paths(config: &str) -> Vec<(Vec<String>, String)> {
    let key = format!(r#"(?:{QUOTED}|[^"'=\[\]{{}}#])+"#);
    let header = Regex::new(&format!(r"^\s*\[\[?({key})\]")).expect("tests try it");
    let entry = Regex::new(&format!("^({key})=(.*)$")).expect("tests try it");
    let part = Regex::new(&format!(r#"{QUOTED}|[^\s."']+"#)).expect("tests try it");
    let parts = |keys: &str| -> Vec<String> {
        let parts = part.find_iter(keys).map(|it| it.as_str());
        let plain = |it: &str| toml_text(it).filter(|_| it.starts_with(['"', '\'']));
        parts
            .map(|it| plain(it).unwrap_or_else(|| it.to_owned()))
            .collect()
    };
    let mut found = Vec::new();
    let mut table = Vec::new();
    for line in lines(config) {
        if let Some(header) = header.captures(line) {
            table = parts(&header[1]);
            found.push((table.clone(), String::new()));
        } else if let Some(entry) = entry.captures(line) {
            let path = table.iter().cloned().chain(parts(&entry[1])).collect();
            found.push((path, entry[2].to_owned()));
        }
    }
    found
}

/// The folders of the `[projects]` tables. Codex CLI does not read the file of an untrusted one.
fn projects_of(config: &str) -> Vec<String> {
    let mut folders: Vec<String> = Vec::new();
    let mut untrusted = Vec::new();
    for (path, value) in toml_paths(config) {
        let [top, folder, ..] = &path[..] else {
            continue;
        };
        if top != "projects" || !is_absolute(true, folder) {
            continue;
        }
        if !folders.iter().any(|it| normal(it) == normal(folder)) {
            folders.push(folder.clone());
        }
        if ["\"untrusted\"", "'untrusted'"]
            .iter()
            .any(|it| value.contains(it))
        {
            untrusted.push(normal(folder));
        }
    }
    folders.retain(|folder| !untrusted.contains(&normal(folder)));
    folders
}

/// The drives that are being read. One that did not answer in time is not asked again until it does,
/// so that reads do not pile up.
static READING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Reads the files, those of each drive one after another and all drives at once, so that a network
/// drive that does not answer holds up only itself. What was not read in time is as if not there.
fn read_within(
    limit: Duration,
    files: impl Iterator<Item = String>,
    read: fn(&str) -> Option<Vec<u8>>,
) -> HashMap<String, String> {
    let mut drives: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for file in files {
        drives.entry(normal(drive(&file))).or_default().push(file);
    }
    let (say, said) = mpsc::channel();
    for (drive, files) in drives {
        if !READING.lock().unwrap().insert(drive.clone()) {
            continue;
        }
        let say = say.clone();
        // One that hangs is left behind; it reads no other file once nobody listens.
        thread::spawn(move || {
            let mut files = files.into_iter();
            files.try_for_each(|file| say.send((read(&file), file)).ok());
            READING.lock().unwrap().remove(&drive);
        });
    }
    drop(say);
    let until = Instant::now() + limit;
    let mut found = HashMap::new();
    while let Ok((config, file)) =
        said.recv_timeout(until.saturating_duration_since(Instant::now()))
    {
        if let Some(config) = config {
            found.insert(file, String::from_utf8_lossy(&config).into_owned());
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;

    #[test]
    fn a_line_of_toml_has_its_whole_path() {
        let config =
            "\u{feff}a = 1\r\n[b.'c.d'] # x\n\"e\\u0041\".f = { g = \"=\" }\n# h = 1\n[[i]]\nj\n";
        let paths = toml_paths(config);
        let path = |keys: &[&str]| keys.iter().map(|it| (*it).to_owned()).collect::<Vec<_>>();
        let expected = [
            (path(&["a"]), " 1".to_owned()),
            (path(&["b", "c.d"]), String::new()),
            (path(&["b", "c.d", "eA", "f"]), " { g = \"=\" }".to_owned()),
            (path(&["i"]), String::new()),
        ];
        assert_eq!(paths, expected);
    }

    #[test]
    fn texts_and_lists_of_toml_are_read_only_in_the_forms_that_codex_writes() {
        assert_eq!(toml_text(r#""a\\b\"""#).as_deref(), Some("a\\b\""));
        assert_eq!(toml_text(r"'a\b'").as_deref(), Some(r"a\b"));
        assert_eq!(toml_text("1"), None);
        assert_eq!(toml_text("\"a\" # x"), None);
        assert_eq!(toml_list(r#"["a", 'b',]"#).unwrap(), ["a", "b"]);
        assert_eq!(toml_list("[1]"), None);
        assert_eq!(toml_list("[]").unwrap().len(), 0);
    }

    #[test]
    fn an_untrusted_project_is_none() {
        let config = r#"
            [projects."C:\\a"]
            trust_level = "trusted"
            [projects.'c:/A']
            [projects.'D:\b']
            trust_level = "untrusted"
            [projects.relative]
        "#;
        assert_eq!(projects_of(config), ["C:\\a"]);
    }

    #[test]
    fn a_drive_that_never_answers_is_not_asked_again_until_it_does() {
        static ASKED: Mutex<Vec<String>> = Mutex::new(Vec::new());
        static ANSWERS: AtomicBool = AtomicBool::new(false);
        const A_MOMENT: Duration = Duration::from_millis(5);
        fn read(file: &str) -> Option<Vec<u8>> {
            ASKED.lock().unwrap().push(file.to_owned());
            while file.starts_with('Q') && !ANSWERS.load(Ordering::Relaxed) {
                thread::sleep(A_MOMENT);
            }
            Some(Vec::new())
        }
        let found = |limit| {
            let files = ["D:\\a", "Q:\\slow", "q:\\next"].map(str::to_owned);
            let mut found: Vec<_> = read_within(limit, files.into_iter(), read)
                .into_keys()
                .collect();
            found.sort();
            found
        };
        for _ in 0..2 {
            assert_eq!(found(100 * A_MOMENT), ["D:\\a"]);
        }
        assert_eq!(ASKED.lock().unwrap().len(), 3);
        ANSWERS.store(true, Ordering::Relaxed);
        while READING.lock().unwrap().contains("q:\\") {
            thread::sleep(A_MOMENT);
        }
        assert_eq!(found(PROJECTS), ["D:\\a", "Q:\\slow", "q:\\next"]);
    }
}
