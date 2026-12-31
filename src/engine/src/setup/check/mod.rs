//! The checks of the 설치 tab (SPEC 3.3, 3.4), as `run-checks.ts` and `checks.ts` of
//! `src/core/setup/` do them: what is looked at, with which limits, and each text that the page
//! shows. They look at files and run version commands. They install nothing, write nothing, and read
//! no login.

mod ai_settings;
mod claude_update;
mod commands;
mod modeling;
pub mod paths;
pub mod pc;
mod retired_mcp;
mod rhino_xml;
mod settings_files;
mod shared_mcp;
mod snapshot;
mod updates;
pub mod versions;

use std::{
    io,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{
        mpsc::{self, RecvTimeoutError},
        Arc, Condvar, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::computer;
use crate::{
    javascript::{iso, now},
    running::{Cancel, Ended},
};
pub use claude_update::stuck_update;
pub use modeling::sha256;
pub use pc::Request;
pub use updates::updates;

/// How many commands run at once.
const AT_ONCE: usize = 6;
/// How long a check may take. Each command has a limit of its own; a file on a drive that hangs has
/// none.
const LIMIT: Duration = Duration::from_secs(5 * 60);
const STUCK: &str = "응답이 없어 확인하지 못했습니다. 다시 확인해 보세요.";

/// Why there is no report.
#[derive(Debug, PartialEq)]
pub enum NoReport {
    Stopped,
    TookTooLong,
}

/// One check of some items. A step of an install looks for programs and folders with one too.
pub struct Pass {
    items: Vec<Value>,
    /// What was found of each. Who needs one that is not there yet finds it out, or waits for who does.
    results: Vec<OnceLock<Value>>,
    /// `check.jsonc` of `setup-manifest/`, and what the checks need of `setup-content/`.
    pub facts: Value,
    pub windows: bool,
    pub home: String,
    /// Windows as it is now, when it could be read.
    snapshot: Option<Value>,
    /// Claude Code's list of plugins, asked once; `None` when the lock was not to be had.
    plugins: OnceLock<Option<Ended>>,
    /// How many more commands may run now.
    free: Mutex<usize>,
    freed: Condvar,
    /// After an install a file alone does not count (SPEC 3.4).
    require_command: bool,
    cancel: Cancel,
}

/// Checks every item but those `without` which it is to do, all at once, and what depends on another
/// after that one.
pub fn run(cancel: &Cancel, without: &[String]) -> Result<Value, NoReport> {
    let started = iso_now();
    let platform = computer::platform();
    let mut facts = computer::facts();
    let items = computer::catalog(&mut facts, &platform)["items"].take();
    let (items, require_command) = (items, false);
    #[cfg(feature = "stand-ins")]
    let (items, require_command) = pc::asked_items().unwrap_or((items, require_command));
    let Value::Array(mut items) = items else {
        unreachable!("made by JSON.stringify")
    };
    items.retain(|item| !without.iter().any(|id| item["id"] == **id));
    let report = |source: &str, results: Vec<Value>| {
        json!({
            "platform": platform,
            "supported": source != "unsupported",
            "startedAt": started,
            "finishedAt": iso_now(),
            "pathSource": if source == "unsupported" { "none" } else { source },
            "results": results,
        })
    };
    if platform != "win32" && platform != "darwin" {
        let unsupported = |item: &Value| {
            json!({
                "id": item["id"],
                "status": "unsupported",
                "pinnedVersion": item["pinnedVersion"],
            })
        };
        return Ok(report(
            "unsupported",
            items.iter().map(unsupported).collect(),
        ));
    }

    let mut pass = Pass::of(items, &mut facts, &platform, cancel);
    pass.require_command = require_command;
    let source = pass.refresh_path();
    let pass = Arc::new(pass);
    pass.find_all()?;
    let results = pass.results.iter().filter_map(OnceLock::get).cloned();
    Ok(report(source, results.collect()))
}

/// Checks some items only, as an install does before and after its steps: what is found of each, in
/// their order. `require_command`: a file alone does not count (SPEC 3.4).
pub fn again(items: Vec<Value>, require_command: bool) -> Vec<Value> {
    let platform = computer::platform();
    let mut facts = computer::facts();
    let mut pass = Pass::of(items, &mut facts, &platform, &Cancel::default());
    pass.require_command = require_command;
    pass.refresh_path();
    let pass = Arc::new(pass);
    // What took too long is not known, and that is what its result says.
    let _ = pass.find_all();
    let stuck = |item: &Value| {
        let mut result = timeout(STUCK);
        result["id"] = item["id"].clone();
        result
    };
    let results = pass.items.iter().zip(&pass.results);
    results
        .map(|(item, found)| found.get().cloned().unwrap_or_else(|| stuck(item)))
        .collect()
}

/// The time as the page and the files have it.
pub fn iso_now() -> Option<String> {
    iso(now() as f64)
}

impl Pass {
    pub fn of(items: Vec<Value>, facts: &mut Value, platform: &str, cancel: &Cancel) -> Self {
        let at_once = AT_ONCE;
        #[cfg(feature = "stand-ins")]
        let at_once = super::stand_ins::number("concurrency").map_or(at_once, |it| it as usize);
        Self {
            results: items.iter().map(|_| OnceLock::new()).collect(),
            items,
            facts: facts["check"].take(),
            windows: platform == "win32",
            home: computer::home().to_string_lossy().into_owned(),
            snapshot: None,
            plugins: OnceLock::new(),
            free: Mutex::new(at_once),
            freed: Condvar::new(),
            require_command: false,
            cancel: cancel.clone(),
        }
    }

    /// Finds out about every item, in a thread each: one that hangs, such as on a drive that does not
    /// answer, is left behind.
    fn find_all(self: &Arc<Self>) -> Result<(), NoReport> {
        let (going, all) = mpsc::channel::<()>();
        for at in 0..self.items.len() {
            let (pass, going) = (self.clone(), going.clone());
            thread::spawn(move || {
                pass.result(at);
                drop(going);
            });
        }
        drop(going);
        let until = Instant::now() + LIMIT;
        let ended = all.recv_timeout(until.saturating_duration_since(Instant::now()));
        if self.cancel.is_cancelled() {
            return Err(NoReport::Stopped);
        }
        match ended {
            Err(RecvTimeoutError::Timeout) => Err(NoReport::TookTooLong),
            _ => Ok(()),
        }
    }

    fn result(&self, at: usize) -> &Value {
        self.results[at].get_or_init(|| {
            let item = &self.items[at];
            let is_missing = |id: &&str| {
                let other = self.items.iter().position(|it| it["id"] == **id);
                other.is_some_and(|other| self.result(other)["status"] == "missing")
            };
            let waiting: Vec<_> = texts(&item["dependsOn"]).filter(is_missing).collect();
            let found = if waiting.contains(&"python") && is_packages(&item["check"]) {
                // Without the one it needs there is nothing to start.
                json!({ "status": "missing", "missingPackages": item["check"]["packages"] })
            } else {
                let found = catch_unwind(AssertUnwindSafe(|| self.look(item)));
                found
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| error("확인하지 못했습니다. 다시 확인해 보세요."))
            };
            let mut result = json!({ "id": item["id"], "pinnedVersion": item["pinnedVersion"] });
            if !waiting.is_empty() {
                result["waitingFor"] = json!(waiting);
            }
            for (name, value) in found.as_object().into_iter().flatten() {
                result[name] = value.clone();
            }
            result
        })
    }

    /// Looks at one item. `None`: what was found makes no sense.
    fn look(&self, item: &Value) -> Option<Value> {
        let spec = &item["check"];
        Some(match text(&spec["kind"]) {
            "command" => self.command(spec, item["pinnedVersion"].as_str()),
            "cli" => self.cli(spec),
            "claude-plugin" => return self.plugin(text(&spec["plugin"])),
            "environment" => self.environment(spec),
            "pip" => self.pip(spec),
            "python-packages" => self.python_packages(spec),
            "shell-path" => self.shell_path(spec),
            "file" => self.file(spec),
            "paseo-settings" => self.paseo_settings(spec),
            "retired-mcp" => self.retired_mcp(),
            "shared-mcp" => self.shared_mcp(),
            "blender" => self.blender(spec),
            "window-control" => self.window_control(text(&spec["host"]))?,
            "zwcad" => self.zwcad(spec),
            "ai-settings" => self.ai_settings(),
            "rhino-settings" => self.rhino_settings(spec),
            _ => return None,
        })
    }

    /// Fills in the `%NAME%` of the catalog's paths.
    pub fn path(&self, template: &str) -> String {
        paths::expand(template, |name| {
            let under_home = |folders: &[&str]| {
                let parts: Vec<_> = [self.home.as_str()]
                    .iter()
                    .chain(folders)
                    .copied()
                    .collect();
                Some(paths::join(true, &parts))
            };
            let name = name.to_lowercase();
            match name.as_str() {
                // Where the user moved it to.
                "documents" => {
                    let moved = self
                        .snapshot
                        .as_ref()
                        .and_then(|it| it["documents"].as_str());
                    return moved
                        .map(str::to_owned)
                        .or_else(|| under_home(&["Documents"]));
                }
                "home" => return Some(self.home.clone()),
                _ => {}
            }
            pc::variable(&name).or_else(|| match name.as_str() {
                "userprofile" => Some(self.home.clone()),
                "appdata" => under_home(&["AppData", "Roaming"]),
                "localappdata" => under_home(&["AppData", "Local"]),
                "programfiles" => Some("C:\\Program Files".to_owned()),
                "systemroot" => Some("C:\\Windows".to_owned()),
                _ => None,
            })
        })
    }

    /// Joined for the system that is checked.
    pub fn join(&self, parts: &[&str]) -> String {
        paths::join(self.windows, parts)
    }

    /// Runs a command when its turn comes.
    fn run(&self, request: &Request) -> io::Result<Ended> {
        let mut free = self.free.lock().unwrap();
        while *free == 0 {
            free = self.freed.wait(free).unwrap();
        }
        *free -= 1;
        drop(free);
        let _turn = Turn(self);
        pc::run(request, &self.cancel)
    }
}

/// While a command runs. Given back also when it fails.
struct Turn<'a>(&'a Pass);

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        *self.0.free.lock().unwrap() += 1;
        self.0.freed.notify_one();
    }
}

/// Whether an item is packages of Python, which need Python to be there.
fn is_packages(spec: &Value) -> bool {
    matches!(text(&spec["kind"]), "pip" | "python-packages")
}

fn is(status: &str) -> Value {
    json!({ "status": status })
}

fn error(message: &str) -> Value {
    json!({ "status": "error", "message": message })
}

fn timeout(message: &str) -> Value {
    json!({ "status": "timeout", "message": message })
}

pub fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub fn texts(value: &Value) -> impl Iterator<Item = &str> {
    list(value).iter().filter_map(Value::as_str)
}

/// The parts of an item, each with whether it is right; the item is there when they all are.
fn of_parts(parts: Vec<Value>) -> Value {
    let is_right = parts.iter().all(|part| part["ok"] == true);
    let mut outcome = is(if is_right { "installed" } else { "missing" });
    outcome["parts"] = parts.into();
    outcome
}

fn part(id: &str, label: &str, is_right: bool) -> Value {
    json!({ "id": id, "label": label, "ok": is_right })
}

/// What the first group of a pattern of the catalog finds, where `^` and `$` are those of a line.
pub fn first_group(pattern: &str, text: &str) -> Option<String> {
    let pattern = regex_lite::Regex::new(&format!("(?m){pattern}")).expect("tests try them all");
    // JavaScript also ends a line before a carriage return.
    let text = text.replace('\r', "\n");
    let group = pattern.captures(&text)?.get(1)?.as_str();
    Some(group.to_owned()).filter(|it| !it.is_empty())
}
