//! What a press of 설치 would do to the AI work settings (SPEC 3.11), as `ai-settings.ts` plans it. A
//! check needs only what happens to each target, not what would be written there.

use std::time::Duration;

use regex_lite::Regex;
use serde_json::{json, Map, Value};

use super::{computer, is, list, modeling::sha256, pc, pc::Request, text, Pass};
use crate::{javascript::is_space, json, programs::Provider};

const PASEO: Duration = Duration::from_secs(30);
/// In a skill folder that AccountSwitch wrote: what it wrote, by SHA-256.
const MANIFEST: &str = ".accountswitch-managed.json";
/// How many names a line shows.
const SHOWN: usize = 3;

/// What happens to one target.
#[derive(Clone, Copy, PartialEq)]
enum Action {
    Add,
    Same,
    /// Only what is missing in it is added.
    Fill,
    /// Ours, and older.
    Update,
    /// Not ours, or changed by someone: it goes to the backup first (ADR-024).
    Replace,
    Skip,
}
use Action::{Add, Fill, Replace, Same, Skip, Update};

struct Row {
    /// `rules:claude`, `skill:<name>`, … as in `ai-settings.ts`.
    id: String,
    action: Action,
    /// What the user is to know of it before the press.
    detail: String,
}

fn row(id: impl Into<String>, action: Action) -> Row {
    Row {
        id: id.into(),
        action,
        detail: String::new(),
    }
}

/// Paseo's own settings, from its command line.
enum Paseo {
    Missing,
    Unreadable,
    Is(Map<String, Value>),
}

impl Pass {
    pub(super) fn ai_settings(&self) -> Value {
        let rows = self.plan();
        let pending: Vec<_> = rows
            .iter()
            .filter(|row| !matches!(row.action, Same | Skip))
            .collect();
        let mut outcome = is(if pending.is_empty() {
            "installed"
        } else {
            "missing"
        });
        if !pending.is_empty() {
            outcome["message"] = self.summary(&pending).into();
        }
        if pending.iter().any(|row| row.action != Add) {
            outcome["detail"] = "바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업합니다.".into();
        }
        outcome["parts"] = parts(&rows).into();
        outcome
    }

    /// The content that the app ships, as far as a check needs it.
    fn shipped(&self) -> &Value {
        &self.facts["ai"]
    }

    fn at_home(&self, folders: &[&str]) -> String {
        let parts: Vec<_> = [self.home.as_str()]
            .iter()
            .chain(folders)
            .copied()
            .collect();
        self.join(&parts)
    }

    fn plan(&self) -> Vec<Row> {
        // What the user chose, in AccountSwitch's own folder. What cannot be read is nothing chosen.
        let choices = pc::data_folder().and_then(|folder| {
            let file = folder.join("ai-settings.json");
            json::parse(&pc::read(&file.to_string_lossy())?).ok()
        });
        let choices = choices.unwrap_or_default();
        let has_codex = pc::program(Provider::Codex).is_some();
        let paseo = self.ask_paseo();

        let mut rows = vec![self.rules("rules:claude", &[".claude", "CLAUDE.md"], &choices)];
        rows.push(if has_codex {
            self.rules("rules:codex", &[".codex", "AGENTS.md"], &choices)
        } else {
            row("rules:codex", Skip)
        });
        rows.push(row("settings", self.settings(&choices)));
        let folders = [("skill", ".claude"), ("agents-skill", ".agents")];
        for (kind, folder) in folders {
            if kind == "agents-skill" && !has_codex {
                rows.push(row("agents-skills", Skip));
                continue;
            }
            let folder = self.at_home(&[folder, "skills"]);
            for (name, files) in self.shipped()["skills"].as_object().into_iter().flatten() {
                rows.push(row(
                    format!("{kind}:{name}"),
                    self.skill(&folder, name, files),
                ));
            }
        }
        // Cleanup for versions before 0.3.48, shipped in v0.3.48 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
        const WITHDRAWN: &str = "slack-in-project";
        for (kind, folder) in folders {
            let folder = self.at_home(&[folder, "skills"]);
            if self.shipped()["skills"].get(WITHDRAWN).is_none()
                && self.has_former(&folder, WITHDRAWN)
            {
                rows.push(row(format!("{kind}:{WITHDRAWN}"), Update));
            }
        }
        rows.push(row("paseo", self.paseo(&paseo)));
        rows.push(self.paseo_plugin(&paseo));
        rows
    }

    /// A rule file. The blocks of ours in it that something else wrote stay and are no change.
    fn rules(&self, id: &str, place: &[&str], choices: &Value) -> Row {
        let Some(bytes) = pc::read(&self.at_home(place)) else {
            return row(id, Add);
        };
        let Some(current) = String::from_utf8(bytes)
            .ok()
            .filter(|it| !it.contains('\0'))
        else {
            return row(id, Skip);
        };
        let current = current.replace("\r\n", "\n");
        let block = "<!-- accountswitch(?::[a-z0-9-]+)?";
        let block = Regex::new(&format!("(?s){block}:start -->.*?{block}:end -->"));
        let block = block.expect("tests try it");
        let mut wanted = text(&self.shipped()["rules"])
            .trim_end_matches(is_space)
            .to_owned()
            + "\n";
        for own in block.find_iter(&current).map(|it| it.as_str()) {
            // Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
            // The note about Rhino, under the marker without a name (#288).
            if !own.starts_with("<!-- accountswitch:start -->") {
                wanted += &format!("\n{own}\n");
            }
        }
        if current == wanted {
            return row(id, Same);
        }
        let without = block.replace_all(&current, "");
        let hash = sha256(without.trim_end_matches(is_space).as_bytes());
        // As AccountSwitch wrote it: only the content went on.
        let is_ours = choices["written"][id] == hash;
        row(id, if is_ours { Update } else { Replace })
    }

    /// `settings.json` of Claude Code, which only gets what it lacks.
    fn settings(&self, choices: &Value) -> Action {
        let Some(bytes) = pc::read(&self.at_home(&[".claude", "settings.json"])) else {
            return Add;
        };
        let current = json::parse(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes));
        let Some(Value::Object(current)) = current.ok() else {
            return Skip;
        };
        let ours = self.shipped()["settings"]
            .as_object()
            .expect("a test reads it");
        // Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
        // What an earlier version shipped goes again, unless the user set it otherwise.
        let retired = self.shipped()["retiredSettings"].as_object();
        let mut retired = retired.into_iter().flatten();
        let has_retired =
            retired.any(|(key, value)| !ours.contains_key(key) && current.get(key) == Some(value));
        let is_changed = lacks(&current, ours)
            || has_retired
            || has_long_window(&current)
            || self.lacks_hook(&Value::Object(current), choices);
        if is_changed {
            Fill
        } else {
            Same
        }
    }

    /// Whether a hook of ours is missing that a press would put in.
    fn lacks_hook(&self, settings: &Value, choices: &Value) -> bool {
        let is_wanted = |name| match name {
            // Turned off by the user.
            "lowUsageNotice" => choices[name] != false,
            // Put in once, so one that the user took out stays out.
            _ => choices[name] != true,
        };
        let mut wanted = ["lowUsageNotice", "cloneHint"]
            .into_iter()
            .filter(|name| is_wanted(name));
        let has_node = self.has_node();
        let facts = computer::facts();
        wanted.any(|name| {
            let ours = &facts["switches"][name];
            let script = self.at_home(&[".claude", "skills", text(&ours["script"])]);
            has_node
                && computer::takes_hooks(settings, &ours["events"])
                && !computer::has_hooks(settings, &script)
        })
    }

    /// A skill in one of the two folders of skills.
    fn skill(&self, folder: &str, name: &str, files: &Value) -> Action {
        let place = self.join(&[folder, name]);
        let read = |relative: &str| pc::read(&self.join(&[&place, relative]));
        let files = files.as_object().into_iter().flatten();
        // Cleanup for versions before 0.3.39, shipped in v0.3.39 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
        let has_former = name == "app-control" && self.has_former(folder, "mcp-in-project");
        let manifest = read(MANIFEST);
        if manifest.is_none() && !files.clone().any(|(relative, _)| read(relative).is_some()) {
            return if has_former { Update } else { Add };
        }
        let Some(written) = manifest.and_then(|it| written_in(&it)) else {
            return Replace;
        };
        let written = written["files"].as_object().into_iter().flatten();
        let is_as = |(relative, hash): (&String, &Value)| {
            read(relative).is_some_and(|bytes| *hash == sha256(&bytes))
        };
        if !written.clone().all(is_as) {
            return Replace;
        }
        // Released up to 0.3.30, whose manifests forgot them.
        let forgotten = self.shipped()["retiredFiles"][name]
            .as_object()
            .into_iter()
            .flatten();
        let forgotten = forgotten
            .flat_map(|(relative, hashes)| list(hashes).iter().map(move |it| (relative, it)));
        // A path counts without its case, so that a rename of its case removes nothing.
        let is_shipped = |relative: &str| {
            let mut shipped = files.clone();
            shipped.any(|(it, _)| it.to_lowercase() == relative.to_lowercase())
        };
        let is_left_over = |(relative, hash): (&String, &Value)| {
            !is_shipped(relative) && is_inside(relative) && is_as((relative, hash))
        };
        let is_same = |(relative, hash): (&String, &Value)| {
            let there = read(relative).map(|it| sha256(String::from_utf8_lossy(&it).as_bytes()));
            there.is_some_and(|there| *hash == there)
        };
        let is_current = !has_former
            && files.clone().all(is_same)
            && !written.chain(forgotten).any(is_left_over);
        if is_current {
            Same
        } else {
            Update
        }
    }

    /// Whether a skill that is no longer shipped is there as AccountSwitch wrote it.
    fn has_former(&self, folder: &str, name: &str) -> bool {
        let manifest = pc::read(&self.join(&[folder, name, MANIFEST]));
        let Some(manifest) = manifest.and_then(|it| written_in(&it)) else {
            return false;
        };
        let is_hash = |it: &str| {
            it.len() == 64 && it.bytes().all(|it| matches!(it, b'0'..=b'9' | b'a'..=b'f'))
        };
        let mut files = manifest["files"].as_object().into_iter().flatten();
        manifest["version"].as_f64() == Some(1.0)
            && manifest["files"].get("SKILL.md").is_some()
            && files
                .all(|(relative, hash)| is_inside(relative) && hash.as_str().is_some_and(is_hash))
    }

    /// What Paseo has set, from `paseo daemon config get --json`.
    fn ask_paseo(&self) -> Paseo {
        let Some(cli) = pc::paseo() else {
            return Paseo::Missing;
        };
        let before: Vec<_> = cli.before.iter().map(|it| it.to_string_lossy()).collect();
        let arguments = before.iter().map(|it| it.as_ref());
        let ended = self.run(&Request {
            program: &cli.program.to_string_lossy(),
            arguments: arguments
                .chain(["daemon", "config", "get", "--json"])
                .collect(),
            limit: PASEO,
            folder: None,
            environment: cli.environment,
        });
        let printed = ended.ok().filter(|it| it.code == Some(0));
        let answer = printed.and_then(|it| {
            let begins = it.output.find('{')?;
            json::parse(&it.output.as_bytes()[begins..]).ok()
        });
        match answer.map(|mut it| it["value"].take()) {
            Some(Value::Object(config)) => Paseo::Is(config),
            _ => Paseo::Unreadable,
        }
    }

    /// Paseo's settings, which only get what they lack: what the user set stays.
    fn paseo(&self, paseo: &Paseo) -> Action {
        let Paseo::Is(config) = paseo else {
            return Skip;
        };
        let ours = self.shipped()["paseo"]
            .as_object()
            .expect("a test reads it");
        let config = Value::Object(config.clone());
        if lacks_leaf(Some(&config), ours, "") {
            Fill
        } else {
            Same
        }
    }

    /// The plugin that archives the workspaces of merged tasks (ADR-046).
    fn paseo_plugin(&self, paseo: &Paseo) -> Row {
        const ID: &str = "paseo-plugin";
        let Paseo::Is(config) = paseo else {
            return row(ID, Skip);
        };
        let name = text(&self.shipped()["plugin"]);
        let home = pc::variable("PASEO_HOME").unwrap_or_else(|| self.at_home(&[".paseo"]));
        let folder = self.join(&[&home, "accountswitch", name]);
        let there = config.get("plugins").and_then(|it| it.get(name));
        // As the Node engine: a value that is nothing there counts as none.
        let there = there.filter(|it| !it.is_null() && **it != false && **it != 0 && **it != "");
        if there.is_some_and(|it| it.is_object() && it["path"] != folder) {
            // Someone else's of the same name.
            return row(ID, Skip);
        }
        let files = self.shipped()["pluginFiles"]
            .as_object()
            .into_iter()
            .flatten();
        let is_same = |(relative, hash): (&String, &Value)| {
            let file = pc::text(&self.join(&[&folder, relative]));
            file.is_some_and(|file| *hash == sha256(file.as_bytes()))
        };
        if there.is_some() {
            let is_current = files.clone().all(is_same);
            return row(ID, if is_current { Same } else { Update });
        }
        let what = "Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다.";
        let more = match config.get("pluginsEnabled") {
            Some(Value::Bool(true)) => "",
            Some(Value::Bool(false)) => {
                " Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다."
            }
            _ => " Paseo의 플러그인 기능도 켭니다.",
        };
        Row {
            detail: format!("{what}{more}"),
            ..row(ID, Add)
        }
    }

    /// What the row says before the press: what it would do, and by name what it found changed.
    fn summary(&self, pending: &[&Row]) -> String {
        let of = |action| pending.iter().filter(move |row| row.action == action);
        let doing = [("새로 넣기", Add), ("채워 넣기", Fill), ("새 버전", Update)];
        let doing = doing.map(|(words, action)| (words, of(action).count()));
        let doing = doing.into_iter().filter(|(_, count)| *count > 0);
        let doing: Vec<_> = doing
            .map(|(words, count)| format!("{words} {count}개"))
            .collect();
        let mut sentences = Vec::new();
        if !doing.is_empty() {
            sentences.push(format!("{}.", doing.join(" · ")));
        }
        let changed: Vec<_> = of(Replace).map(|row| label(&row.id)).collect();
        if !changed.is_empty() {
            let mut names = changed[..changed.len().min(SHOWN)].join(", ");
            if changed.len() > SHOWN {
                names += &format!(" 외 {}개", changed.len() - SHOWN);
            }
            let count = changed.len();
            sentences.push(format!(
                "고쳐져 있거나 따로 있던 {count}개({names})는 백업한 뒤 새 버전으로 바꿉니다."
            ));
        }
        let details = pending.iter().map(|row| row.detail.clone());
        sentences.extend(details.filter(|it| !it.is_empty()));
        sentences.join(" ")
    }
}

/// The rows as a few parts, so that thirty skills are one line. One whose program is missing is none.
fn parts(rows: &[Row]) -> Vec<Value> {
    type Is = fn(&str) -> bool;
    let kinds: [(&str, &str, Is); 6] = [
        ("rules:claude", "전체 규칙", |id| id == "rules:claude"),
        ("rules:codex", "Codex CLI 규칙", |id| id == "rules:codex"),
        ("settings", "Claude 설정", |id| id == "settings"),
        ("skills", "스킬", |id| id.starts_with("skill:")),
        ("agents-skills", "Codex CLI 스킬", |id| {
            id.starts_with("agents-skill")
        }),
        ("paseo", "Paseo 설정", |id| id.starts_with("paseo")),
    ];
    let part = |(id, label, is_it): (&str, &str, Is)| {
        let own = rows
            .iter()
            .filter(|row| is_it(&row.id) && row.action != Skip);
        let count = own.clone().count();
        let left = own.filter(|row| row.action != Same).count();
        let label = match (count, left) {
            (0, _) => return None,
            (1, _) => label.to_owned(),
            (_, 0) => format!("{label} {count}개"),
            _ => format!("{label} {count}개 중 {left}개 남음"),
        };
        Some(json!({ "id": id, "label": label, "ok": left == 0 }))
    };
    kinds.into_iter().filter_map(part).collect()
}

/// What the page calls a row that can be found changed.
fn label(id: &str) -> String {
    match id.split_once(':') {
        Some(("rules", "claude")) => "전체 규칙".to_owned(),
        Some(("rules", _)) => "Codex CLI 규칙".to_owned(),
        Some(("agents-skill", name)) => format!("Codex CLI 스킬 {name}"),
        _ => format!("스킬 {}", id.trim_start_matches("skill:")),
    }
}

/// Whether settings lack something of ours. What is there stays, whatever it says.
fn lacks(current: &Map<String, Value>, ours: &Map<String, Value>) -> bool {
    ours.iter()
        .any(|(key, value)| match (current.get(key), value) {
            (None, _) => true,
            (Some(Value::Object(current)), Value::Object(ours)) => lacks(current, ours),
            _ => false,
        })
}

/// The same for Paseo, which is told each value by its path: also one below something that is no group
/// is lacking. A group whose keys are names is told as a whole.
fn lacks_leaf(config: Option<&Value>, ours: &Map<String, Value>, at: &str) -> bool {
    ours.iter().any(|(key, value)| {
        let own = config.and_then(|it| it.get(key));
        let at = format!("{at}{key}");
        match value {
            Value::Object(ours) if at == "agents.providers" => {
                lacks(own.and_then(Value::as_object).unwrap_or(&Map::new()), ours)
            }
            Value::Object(ours) => lacks_leaf(own, ours, &format!("{at}.")),
            _ => own.is_none(),
        }
    })
}

// Cleanup for versions before 0.3.45, shipped in v0.3.45 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
/// Whether a model still has the long window that an earlier version gave it.
fn has_long_window(settings: &Map<String, Value>) -> bool {
    let is = |settings: &Value, window: f64| settings["autoCompactWindow"].as_f64() == Some(window);
    let models = settings.get("modelSettings").and_then(Value::as_object);
    let mut models = models.into_iter().flat_map(Map::values);
    settings.get("autoCompactWindow").and_then(Value::as_f64) == Some(300_000.0)
        && models.any(|model| is(model, 1_000_000.0))
}

/// The manifest of a skill folder, when it is one.
fn written_in(manifest: &[u8]) -> Option<Value> {
    json::parse(manifest)
        .ok()
        .filter(|it| it["files"].is_object())
}

/// A path of a manifest counts only when it stays inside the skill's folder.
fn is_inside(relative: &str) -> bool {
    !relative.contains(['\\', ':']) && relative.split('/').all(|it| !["", ".", ".."].contains(&it))
}
