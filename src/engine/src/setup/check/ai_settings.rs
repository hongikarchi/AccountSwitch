//! What a press of 설치 would do to the AI work settings (SPEC 3.11), as `ai-settings.ts` plans it, for
//! the row of the page and for the press itself. It only reads; `install/ai_settings.rs` writes.

use std::{convert::Infallible, io, time::Duration};

use regex_lite::Regex;
use serde_json::{json, Map, Value};

use super::{computer, is, list, pc, pc::Request, sha256, text, Pass};
use crate::{
    javascript::is_space,
    json,
    programs::{PaseoCli, Provider},
    running::Ended,
    setup::install::{
        ai_settings::{
            said,
            Action::{self, Add, Fill, Replace, Same, Skip, Update},
            Choices, Former, LeftOver, Row, Write, MANIFEST,
        },
        switches,
    },
};

const PASEO: Duration = Duration::from_secs(30);
/// The one map in Paseo's settings whose keys are names. It is told only as a whole.
const PASEO_PROVIDERS: &str = "agents.providers";

fn left_alone(id: impl Into<String>, action: Action) -> Row {
    Row {
        id: id.into(),
        target: String::new(),
        action,
        detail: String::new(),
        write: None,
    }
}

impl Pass {
    pub(super) fn ai_settings(&self) -> Value {
        let saved = pc::data_folder()
            .and_then(|folder| pc::read(&folder.join(Choices::FILE).to_string_lossy()));
        let Ok(rows) = self.plan_ai_settings(&Choices::of(saved), |cli, arguments| {
            let before: Vec<_> = cli.before.iter().map(|it| it.to_string_lossy()).collect();
            let before = before.iter().map(|it| it.as_ref());
            Ok::<_, Infallible>(self.run(&Request {
                program: &cli.program.to_string_lossy(),
                arguments: before.chain(arguments.iter().copied()).collect(),
                limit: PASEO,
                folder: None,
                environment: cli.environment,
            }))
        });
        let pending: Vec<_> = rows.iter().filter(|row| row.is_pending()).collect();
        let mut outcome = is(if pending.is_empty() {
            "installed"
        } else {
            "missing"
        });
        if !pending.is_empty() {
            outcome["message"] = said(&pending, false).into();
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

    /// How a place is shown. With `/`: Korean fonts draw a backslash as the sign of the won.
    pub fn show(&self, path: &str) -> String {
        let below = path.split_at_checked(self.home.len());
        let below = below.filter(|(home, _)| home.to_lowercase() == self.home.to_lowercase());
        let shown = below.map_or(path.to_owned(), |(_, below)| format!("~{below}"));
        shown.replace('\\', "/")
    }

    /// Paseo's own folder, which `PASEO_HOME` moves.
    pub fn paseo_folder(&self) -> String {
        let moved = pc::variable("PASEO_HOME").map(|it| self.join(&[&it]));
        moved.unwrap_or_else(|| self.at_home(&[".paseo"]))
    }

    /// Whether Claude Code finds the program that runs our hooks.
    pub fn can_run_hooks(&self) -> bool {
        self.has_node()
    }

    /// The script that the handlers of a switch run.
    pub fn hook_script(&self, switch: &Value) -> String {
        self.at_home(&[".claude", "skills", text(&switch["script"])])
    }

    /// One row for each target, in a fixed order. `ask` runs Paseo's command line.
    pub fn plan_ai_settings<E>(
        &self,
        choices: &Choices,
        ask: impl FnOnce(&PaseoCli, &[&str]) -> Result<io::Result<Ended>, E>,
    ) -> Result<Vec<Row>, E> {
        let has_codex = pc::program(Provider::Codex).is_some();
        let config = match pc::paseo() {
            Some(cli) => config_in(ask(&cli, &["daemon", "config", "get", "--json"])?),
            None => None,
        };

        let mut rows = vec![self.rules("rules:claude", &[".claude", "CLAUDE.md"], choices)];
        rows.push(if has_codex {
            self.rules("rules:codex", &[".codex", "AGENTS.md"], choices)
        } else {
            left_alone("rules:codex", Skip)
        });
        rows.push(self.settings(choices));
        let folders = [("skill", ".claude"), ("agents-skill", ".agents")];
        for (kind, folder) in folders {
            if kind == "agents-skill" && !has_codex {
                rows.push(left_alone("agents-skills", Skip));
                continue;
            }
            let folder = self.at_home(&[folder, "skills"]);
            for (name, files) in self.shipped()["skills"].as_object().into_iter().flatten() {
                rows.push(self.skill(format!("{kind}:{name}"), &folder, name, files));
            }
        }
        // Cleanup for versions before 0.3.48, shipped in v0.3.48 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
        const WITHDRAWN: &str = "slack-in-project";
        for (kind, folder) in folders {
            let folder = self.at_home(&[folder, "skills"]);
            if self.shipped()["skills"].get(WITHDRAWN).is_some() {
                continue;
            }
            if let Some(former) = self.former(&folder, WITHDRAWN) {
                rows.push(Row {
                    target: self.show(&former.folder),
                    write: Some(Write::Withdraw(former)),
                    ..left_alone(format!("{kind}:{WITHDRAWN}"), Update)
                });
            }
        }
        rows.push(self.paseo(config.as_ref()));
        // After the settings, which may turn Paseo's plugins on.
        rows.push(self.paseo_plugin(config.as_ref()));
        Ok(rows)
    }

    /// A rule file. The blocks of ours in it that something else wrote stay and are no change.
    fn rules(&self, id: &str, place: &[&str], choices: &Choices) -> Row {
        let path = self.at_home(place);
        let current = match pc::read(&path).map(String::from_utf8) {
            None => None,
            Some(Ok(text)) if !text.contains('\0') => Some(text.replace("\r\n", "\n")),
            Some(_) => return left_alone(id, Skip),
        };
        let block = "<!-- accountswitch(?::[a-z0-9-]+)?";
        let block = Regex::new(&format!("(?s){block}:start -->.*?{block}:end -->"));
        let block = block.expect("tests try it");
        let hash = |text: &str| {
            let text = text.replace("\r\n", "\n");
            let without = block.replace_all(&text, "");
            sha256(without.trim_end_matches(is_space).as_bytes())
        };
        let mut wanted = text(&self.shipped()["rules"])
            .trim_end_matches(is_space)
            .to_owned()
            + "\n";
        let own = block.find_iter(current.as_deref().unwrap_or_default());
        for own in own.map(|it| it.as_str()) {
            // Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
            // The note about Rhino, under the marker without a name (#288).
            if !own.starts_with("<!-- accountswitch:start -->") {
                wanted += &format!("\n{own}\n");
            }
        }
        let action = match &current {
            None => Add,
            Some(current) if *current == wanted => return left_alone(id, Same),
            // As AccountSwitch wrote it: only the content went on.
            Some(current) if choices.written.get(id) == Some(&hash(current).into()) => Update,
            Some(_) => Replace,
        };
        Row {
            target: self.show(&path),
            write: Some(Write::File {
                path,
                hash: Some(hash(&wanted)),
                text: wanted,
            }),
            ..left_alone(id, action)
        }
    }

    /// `settings.json` of Claude Code, which only gets what it lacks.
    fn settings(&self, choices: &Choices) -> Row {
        const ID: &str = "settings";
        let path = self.at_home(&[".claude", "settings.json"]);
        let bytes = pc::read(&path);
        let parsed = bytes.as_deref().map_or(Some(json!({})), switches::parse);
        let Some(mut settings) = parsed.filter(Value::is_object) else {
            return left_alone(ID, Skip);
        };
        let own = settings.as_object_mut().expect("it was looked at");
        let ours = self.shipped()["settings"].as_object();
        let ours = ours.expect("a test reads it");
        let mut is_changed = merge(own, ours);
        // Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
        // What an earlier version shipped goes again, unless the user set it otherwise.
        let retired = self.shipped()["retiredSettings"].as_object();
        for (key, value) in retired.into_iter().flatten() {
            if !ours.contains_key(key) && own.get(key) == Some(value) {
                own.shift_remove(key);
                is_changed = true;
            }
        }
        is_changed |= remove_long_windows(own);
        is_changed |= self.add_hooks(&mut settings, choices);
        let action = match (&bytes, is_changed) {
            (None, _) => Add,
            (_, true) => Fill,
            (_, false) => return left_alone(ID, Same),
        };
        Row {
            target: self.show(&path),
            write: Some(Write::File {
                path,
                text: switches::like(bytes.as_deref(), &settings),
                hash: None,
            }),
            ..left_alone(ID, action)
        }
    }

    /// Puts our hooks in, each unless it is there or cannot or may not be. Whether there was one.
    fn add_hooks(&self, settings: &mut Value, choices: &Choices) -> bool {
        let wanted = [
            ("lowUsageNotice", !choices.is_notice_off),
            ("cloneHint", !choices.has_clone_hint),
        ];
        let has_node = self.has_node();
        let facts = computer::facts();
        let mut is_changed = false;
        for (name, _) in wanted
            .iter()
            .filter(|(_, is_wanted)| *is_wanted && has_node)
        {
            let ours = &facts["switches"][name];
            let script = self.hook_script(ours);
            if computer::takes_hooks(settings, &ours["events"])
                && !computer::has_hooks(settings, &script)
            {
                let settings = settings.as_object_mut().expect("it was looked at");
                switches::with_hooks(settings, &script, ours);
                is_changed = true;
            }
        }
        is_changed
    }

    /// A skill in one of the two folders of skills.
    fn skill(&self, id: String, folder: &str, name: &str, files: &Value) -> Row {
        let place = self.join(&[folder, name]);
        let read = |relative: &str| pc::read(&self.join(&[&place, relative]));
        let shipped = files.as_object().into_iter().flatten();
        // Cleanup for versions before 0.3.39, shipped in v0.3.39 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
        let former = (name == "app-control").then_some("mcp-in-project");
        let former = former.and_then(|it| self.former(folder, it));
        let manifest = read(MANIFEST);
        let is_there = manifest.is_some()
            || shipped
                .clone()
                .any(|(relative, _)| read(relative).is_some());
        let written = manifest.and_then(|it| written_in(&it));
        let written = written.as_ref().map(|it| &it["files"]);
        let left_over = self.left_over(&place, name, files, written);
        let is_ours = written.is_some_and(|written| {
            let mut written = written.as_object().into_iter().flatten();
            written.all(|(relative, hash)| read(relative).is_some_and(|it| *hash == sha256(&it)))
        });
        let is_same = |(relative, hash): (&String, &Value)| {
            let there = read(relative).map(|it| sha256(String::from_utf8_lossy(&it).as_bytes()));
            there.is_some_and(|there| *hash == there)
        };
        let action = match (is_there, is_ours) {
            (false, _) if former.is_none() => Add,
            (true, false) => Replace,
            (true, true)
                if former.is_none() && left_over.is_empty() && shipped.clone().all(is_same) =>
            {
                return left_alone(id, Same)
            }
            _ => Update,
        };
        Row {
            target: self.show(&place),
            write: Some(Write::Skill {
                name: name.to_owned(),
                folder: place,
                left_over,
                former,
            }),
            ..left_alone(id, action)
        }
    }

    /// The files in the folder of a skill that AccountSwitch wrote and no longer ships, unchanged since:
    /// the folder's own manifest names them.
    fn left_over(
        &self,
        place: &str,
        name: &str,
        files: &Value,
        written: Option<&Value>,
    ) -> Vec<LeftOver> {
        let named = |of: Option<&Value>| of.and_then(Value::as_object).cloned();
        let written = named(written).unwrap_or_default();
        let written = written
            .into_iter()
            .map(|(relative, hash)| (relative, vec![hash]));
        // Released up to 0.3.30, whose manifests forgot them.
        let forgotten = named(self.shipped()["retiredFiles"].get(name)).unwrap_or_default();
        let forgotten = forgotten
            .into_iter()
            .map(|(relative, hashes)| (relative, list(&hashes).to_vec()));
        // A path counts without its case, so that a rename of its case removes nothing.
        let is_shipped = |relative: &str| {
            let mut shipped = files.as_object().into_iter().flatten();
            shipped.any(|(it, _)| it.to_lowercase() == relative.to_lowercase())
        };
        let mut known: Vec<LeftOver> = Vec::new();
        for (relative, hashes) in written.chain(forgotten) {
            let hashes = hashes.iter().filter_map(Value::as_str).map(str::to_owned);
            let hashes: Vec<_> = hashes.collect();
            if hashes.is_empty() || is_shipped(&relative) || !is_inside(&relative) {
                continue;
            }
            match known.iter_mut().find(|it| it.relative == relative) {
                Some(it) => it.hashes.extend(hashes),
                None => known.push(LeftOver { relative, hashes }),
            }
        }
        known.retain(|it| {
            let there = pc::read(&self.join(&[place, &it.relative]));
            there.is_some_and(|there| it.hashes.contains(&sha256(&there)))
        });
        known
    }

    /// A skill that is no longer shipped, when it is there as AccountSwitch wrote it.
    fn former(&self, folder: &str, name: &str) -> Option<Former> {
        let folder = self.join(&[folder, name]);
        let bytes = pc::read(&self.join(&[&folder, MANIFEST]))?;
        let manifest = written_in(&bytes)?;
        let is_hash = |it: &str| {
            it.len() == 64 && it.bytes().all(|it| matches!(it, b'0'..=b'9' | b'a'..=b'f'))
        };
        let written = &manifest["files"];
        let mut files = written.as_object().into_iter().flatten();
        let is_ours = manifest["version"].as_f64() == Some(1.0)
            && written.get("SKILL.md").is_some()
            && files
                .all(|(relative, hash)| is_inside(relative) && hash.as_str().is_some_and(is_hash));
        if !is_ours {
            return None;
        }
        let mut left_over = self.left_over(&folder, name, &Value::Null, Some(written));
        // Last, so a removal that fails can still be tried again by it.
        left_over.push(LeftOver {
            relative: MANIFEST.to_owned(),
            hashes: vec![sha256(&bytes)],
        });
        Some(Former { folder, left_over })
    }

    /// Paseo's settings, which only get what they lack: what the user set stays.
    fn paseo(&self, config: Option<&Value>) -> Row {
        const ID: &str = "paseo";
        let Some(config) = config else {
            return left_alone(ID, Skip);
        };
        let ours = &self.shipped()["paseo"];
        let mut values = Vec::new();
        if let Some(ours) = ours["agents"]["providers"].as_object() {
            let own = config["agents"]["providers"].as_object();
            let mut own = own.cloned().unwrap_or_default();
            if merge(&mut own, ours) {
                values.push((PASEO_PROVIDERS.to_owned(), own.into()));
            }
        }
        lacking(Some(config), ours, "", &mut values);
        if values.is_empty() {
            return left_alone(ID, Same);
        }
        Row {
            target: self.show(&self.join(&[&self.paseo_folder(), "config.json"])),
            write: Some(Write::Paseo(values)),
            ..left_alone(ID, Fill)
        }
    }

    /// The plugin that archives the workspaces of merged tasks (ADR-046).
    fn paseo_plugin(&self, config: Option<&Value>) -> Row {
        const ID: &str = "paseo-plugin";
        let Some(config) = config else {
            return left_alone(ID, Skip);
        };
        let name = text(&self.shipped()["plugin"]);
        let folder = self.join(&[&self.paseo_folder(), "accountswitch", name]);
        let there = config["plugins"].get(name);
        // As the Node engine: a value that is nothing there counts as none.
        let there = there.filter(|it| !it.is_null() && **it != false && **it != 0 && **it != "");
        if there.is_some_and(|it| it.is_object() && it["path"] != folder) {
            // Someone else's of the same name.
            return left_alone(ID, Skip);
        }
        let mut files = self.shipped()["pluginFiles"]
            .as_object()
            .into_iter()
            .flatten();
        let is_same = |(relative, hash): (&String, &Value)| {
            let file = pc::text(&self.join(&[&folder, relative]));
            file.is_some_and(|file| *hash == sha256(file.as_bytes()))
        };
        if there.is_some() && files.all(is_same) {
            return left_alone(ID, Same);
        }
        let target = self.show(&folder);
        if there.is_some() {
            return Row {
                target,
                write: Some(Write::Plugin {
                    folder,
                    register: None,
                }),
                ..left_alone(ID, Update)
            };
        }
        let mut plugins = config["plugins"].as_object().cloned().unwrap_or_default();
        let own = json!({ "source": "directory", "path": folder });
        plugins.insert(name.to_owned(), own);
        let what = "Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다.";
        let more = match config.get("pluginsEnabled") {
            Some(Value::Bool(true)) => "",
            Some(Value::Bool(false)) => {
                " Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다."
            }
            _ => " Paseo의 플러그인 기능도 켭니다.",
        };
        Row {
            target,
            detail: format!("{what}{more}"),
            write: Some(Write::Plugin {
                folder,
                register: Some(plugins.into()),
            }),
            ..left_alone(ID, Add)
        }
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

/// What Paseo has set, as `paseo daemon config get --json` prints it. `None` when it cannot be read.
fn config_in(ended: io::Result<Ended>) -> Option<Value> {
    let ended = ended.ok().filter(|it| it.code == Some(0))?;
    let begins = ended.output.find('{')?;
    let mut answer = json::parse(&ended.output.as_bytes()[begins..]).ok()?;
    Some(answer["value"].take()).filter(Value::is_object)
}

/// Adds what is missing. What is there stays, whatever it says. Whether something was missing.
fn merge(current: &mut Map<String, Value>, ours: &Map<String, Value>) -> bool {
    let mut is_changed = false;
    for (key, value) in ours {
        match (current.get_mut(key), value) {
            (None, _) => {
                current.insert(key.clone(), value.clone());
                is_changed = true;
            }
            (Some(Value::Object(current)), Value::Object(ours)) => {
                is_changed |= merge(current, ours);
            }
            _ => {}
        }
    }
    is_changed
}

/// The same for Paseo, which is told each value by its path: also one below something that is no group
/// is lacking.
fn lacking(config: Option<&Value>, ours: &Value, at: &str, values: &mut Vec<(String, Value)>) {
    for (key, value) in ours.as_object().into_iter().flatten() {
        let own = config.and_then(|it| it.get(key));
        let at = format!("{at}{key}");
        if at == PASEO_PROVIDERS {
            continue;
        }
        if value.is_object() {
            lacking(own, value, &format!("{at}."), values);
        } else if own.is_none() {
            values.push((at, value.clone()));
        }
    }
}

// Cleanup for versions before 0.3.45, shipped in v0.3.45 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
/// Takes the long window away that an earlier version gave to a model. Whether there was one.
fn remove_long_windows(settings: &mut Map<String, Value>) -> bool {
    const WINDOW: &str = "autoCompactWindow";
    if settings.get(WINDOW).and_then(Value::as_f64) != Some(300_000.0) {
        return false;
    }
    let models = settings.get_mut("modelSettings");
    let Some(models) = models.and_then(Value::as_object_mut) else {
        return false;
    };
    let mut is_changed = false;
    models.retain(|_, model| {
        let Some(model) = model.as_object_mut() else {
            return true;
        };
        if model.get(WINDOW).and_then(Value::as_f64) != Some(1_000_000.0) {
            return true;
        }
        model.shift_remove(WINDOW);
        is_changed = true;
        !model.is_empty()
    });
    is_changed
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

#[cfg(test)]
mod tests {
    use std::{env, fs, process};

    use super::*;
    use crate::running::Cancel;

    /// Through a run only the files that really left the skills could be tried, whose text is gone.
    #[test]
    fn a_file_that_the_manifests_forgot_is_known_by_every_text_it_was_released_with() {
        let name = format!("accountswitch-forgotten-{}", process::id());
        let home = env::temp_dir().join(name);
        let place = home.join("demo");
        fs::create_dir_all(&place).unwrap();
        let mut facts = computer::facts();
        let mut pass = Pass::of(vec![], &mut facts, "win32", &Cancel::default());
        pass.windows = cfg!(windows);
        let released = [sha256(b"first"), sha256(b"second")];
        pass.facts["ai"]["retiredFiles"] = json!({ "demo": { "old.js": released } });
        let place = place.to_string_lossy();
        let found = |text: &str, written: Option<&Value>| {
            fs::write(pass.join(&[&place, "old.js"]), text).unwrap();
            let left_over = pass.left_over(&place, "demo", &json!({}), written);
            left_over
                .into_iter()
                .map(|it| it.relative)
                .collect::<Vec<_>>()
        };
        assert_eq!(found("first", None), ["old.js"]);
        assert_eq!(found("second", None), ["old.js"]);
        assert!(found("mine", None).is_empty());
        // One that the manifest does name is the same file, and not another.
        let written = json!({ "old.js": sha256(b"third") });
        assert_eq!(found("third", Some(&written)), ["old.js"]);
        assert_eq!(found("first", Some(&written)), ["old.js"]);
        fs::remove_dir_all(home).unwrap();
    }
}
