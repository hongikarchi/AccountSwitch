//! What the engine knows of the setup without Node: what is on this computer, and the facts of the
//! TypeScript that `build.rs` put in.

use std::{
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Once, OnceLock},
    time::Duration,
};

use serde_json::{json, Value};

use super::node;
use crate::{
    json,
    programs::{self, Provider},
    running::{hidden, of_system, output_of},
};

/// Made by `scripts/setup-facts.mjs`. It is read again each time, which takes no time: the engine
/// needs it seldom, and does not hold it.
const FACTS: &str = include_str!(concat!(env!("OUT_DIR"), "/setup_facts.json"));

/// PATH as Windows has it now. In UTF-8: the console's own characters break a Korean user name.
const REGISTRY_PATH: &str = "$ErrorActionPreference='Stop';\
    [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);\
    [Console]::Write([Environment]::ExpandEnvironmentVariables(\
    [Environment]::GetEnvironmentVariable('Path','Machine')+';'+\
    [Environment]::GetEnvironmentVariable('Path','User')))";
const REGISTRY_LIMIT: Duration = Duration::from_secs(15);

static DATA_FOLDER: OnceLock<PathBuf> = OnceLock::new();
/// macOS: the PATH that this engine started with. From it a check tells what a new terminal finds.
static START_PATH: OnceLock<OsString> = OnceLock::new();

pub fn start(data_folder: &Path) {
    DATA_FOLDER.get_or_init(|| data_folder.to_owned());
    // A second engine does not get here, so what is there was left by one that went down in a run.
    no_run();
    if cfg!(target_os = "macos") {
        let path = env::var_os("PATH").unwrap_or_default();
        // SPEC 3.12: from the start, so the accounts find a `codex` that asks for `node`.
        let home = programs::home();
        env::set_var("PATH", mac_path(&path.to_string_lossy(), &home));
        START_PATH.get_or_init(|| path);
    }
}

fn data_folder() -> &'static Path {
    DATA_FOLDER.get().expect("the engine started")
}

/// Takes away the file that tells the PC program that a run goes on (SPEC 3.4).
pub fn no_run() {
    // One that stays only costs a question when quitting.
    let _ = fs::remove_file(data_folder().join("setup-running"));
}

/// The Node engine, which is beside this one.
pub fn node_engine() -> Command {
    let beside = || {
        let name = format!("AccountSwitch-setup{}", env::consts::EXE_SUFFIX);
        hidden(env::current_exe().unwrap_or_default().with_file_name(name))
    };
    #[cfg(feature = "stand-ins")]
    let mut command = super::stand_ins::node_engine().unwrap_or_else(beside);
    #[cfg(not(feature = "stand-ins"))]
    let mut command = beside();
    if let Some(path) = START_PATH.get() {
        command.env("PATH", path);
    }
    command
}

fn facts() -> Value {
    serde_json::from_str(FACTS).expect("made by JSON.stringify")
}

/// As `SetupService.overview`.
pub fn overview() -> Value {
    let platform = platform();
    // Once per engine, so that the wizard does not open because of a PATH from before an install.
    static PATH_READ: Once = Once::new();
    PATH_READ.call_once(read_registry_path);
    let mut catalogs = facts()["catalogs"].take();
    let known = catalogs.get(&platform).is_some();
    let catalog = catalogs[if known { &platform } else { "other" }].take();
    let (state_file, state) = state_in(&data_folder().join("setup-state.json"));
    let state_file_exists = state_file != "missing";
    let claude_installed = is_claude_there();
    json!({
        "platform": platform,
        "supported": known,
        "catalog": catalog,
        "lastCheck": node::last_check(),
        "state": state,
        "stateFile": state_file,
        "runActive": node::is_active(&node::run()),
        "autoOpen": {
            "open": platform == "win32" && !state_file_exists && !claude_installed,
            "stateFileExists": state_file_exists,
            "claudeInstalled": claude_installed,
        },
    })
}

/// Reads PATH again on Windows, where the one of a running program goes stale (SPEC 3.5).
fn read_registry_path() {
    #[cfg(feature = "stand-ins")]
    if super::stand_ins::pc().is_some() {
        return;
    }
    if !cfg!(windows) {
        return;
    }
    let powershell = programs::of_windows("WindowsPowerShell\\v1.0\\powershell.exe");
    let mut command = of_system(&powershell);
    command.args(["-NoProfile", "-NonInteractive", "-Command", REGISTRY_PATH]);
    let path = each_once(&output_of(&mut command, REGISTRY_LIMIT));
    if !path.is_empty() {
        env::set_var("PATH", path);
    }
}

/// The folders of a PATH of Windows, each only where it comes first.
fn each_once(path: &str) -> String {
    let mut folders: Vec<&str> = Vec::new();
    for folder in path.split(';').map(str::trim) {
        let quoted = folder.strip_prefix('"').and_then(|it| it.strip_suffix('"'));
        let folder = quoted.unwrap_or(folder);
        let same = |it: &&str| it.to_lowercase() == folder.to_lowercase();
        if !folder.is_empty() && !folders.iter().any(same) {
            folders.push(folder);
        }
    }
    folders.join(";")
}

/// SPEC 3.12: the folders where programs get installed go after what the user has.
fn mac_path(start: &str, home: &Path) -> String {
    let facts = facts();
    let more = facts["macFolders"].as_array().into_iter().flatten();
    let more = more.filter_map(Value::as_str);
    let more = more.map(|it| it.replace("%HOME%", &home.to_string_lossy()));
    let mut folders: Vec<String> = start
        .split(':')
        .filter(|it| !it.is_empty())
        .map(str::to_owned)
        .collect();
    let start = folders.clone();
    let same = |a: &str, b: &str| a.trim_end_matches('/') == b.trim_end_matches('/');
    folders.extend(more.filter(|folder| !start.iter().any(|it| same(it, folder))));
    folders.join(":")
}

/// What `state.ts` calls the file, and what is in it. A damaged one belongs to someone who has been
/// here, so it is there all the same.
fn state_in(file: &Path) -> (&'static str, Value) {
    if !file.exists() {
        return ("missing", Value::Null);
    }
    let state = fs::read(file).ok();
    let state = state.and_then(|state| known_state(&json::parse(&state).ok()?));
    state.map_or(("corrupt", Value::Null), |state| ("ok", state))
}

/// The fields of the schema in `state.ts`, in its order; nothing when one has another form.
fn known_state(state: &Value) -> Option<Value> {
    let is_text = |value: &Value| value.is_string();
    let is_mode = |value: &Value| matches!(value.as_str(), Some("check" | "auto"));
    let mut known = json!({ "version": 1 });
    if state["version"].as_f64() != Some(1.0) {
        return None;
    }
    copy(state, &mut known, "mode", is_mode)?;
    if state.get("finishedAt").is_some() {
        copy(state, &mut known, "finishedAt", is_text)?;
    }
    known["items"] = json!({});
    for (id, item) in state["items"].as_object()? {
        let mut own = json!({});
        copy(item, &mut own, "status", is_text)?;
        if item.get("version").is_some() {
            copy(item, &mut own, "version", is_text)?;
        }
        copy(item, &mut own, "at", is_text)?;
        known["items"][id] = own;
    }
    Some(known)
}

fn copy(from: &Value, to: &mut Value, name: &str, is_right: fn(&Value) -> bool) -> Option<()> {
    let value = from.get(name).filter(|value| is_right(value))?;
    to[name] = value.clone();
    Some(())
}

/// Whether a handler of this switch is in Claude Code's settings, whoever changed them last
/// (`hooksOn` of `hook-switch.ts`).
pub fn is_on(switch: &str) -> bool {
    let home = home();
    let settings = fs::read(home.join(".claude").join("settings.json"));
    let settings = settings.ok().and_then(|settings| {
        let text = settings.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&settings);
        json::parse(text).ok()
    });
    let ours = facts()["switches"][switch].take();
    let script = ours["script"].as_str().unwrap_or_default();
    let script = format!("{}/{script}", home.join(".claude/skills").display());
    settings.is_some_and(|settings| has_handler(&settings, &ours["events"], &script))
}

fn has_handler(settings: &Value, events: &Value, script: &str) -> bool {
    let Some(hooks) = settings["hooks"].as_object() else {
        return false;
    };
    // The lists that ours go into have a form that we do not know: then none is ours.
    let events = events.as_array().into_iter().flatten();
    let lists = events.filter_map(|event| hooks.get(event.as_str()?));
    if !lists.clone().all(|list| list.is_array() || list.is_null()) {
        return false;
    }
    let plain = |path: &str| path.replace('\\', "/").to_lowercase();
    let script = plain(script);
    let is_ours = |argument: &Value| argument.as_str().is_some_and(|it| plain(it) == script);
    let each = |list: &Value| list.as_array().cloned().unwrap_or_default();
    hooks
        .values()
        .flat_map(each)
        .flat_map(|group| each(&group["hooks"]))
        .any(|handler| each(&handler["args"]).iter().any(is_ours))
}

/// An update of Claude Code that stopped after moving the old program aside and before putting the
/// new one in its place (`claude-update.ts`).
pub fn is_claude_stuck() -> bool {
    if platform() != "win32" || is_claude_there() {
        return false;
    }
    let home = home();
    // Written out, because a test pretends to be Windows on a Mac.
    let bin = format!("{}\\.local\\bin", home.display());
    let versions = format!("{}\\.local\\share\\claude\\versions", home.display());
    let is_left_over = |name: &String| {
        let name = name.to_ascii_lowercase();
        let rest = name.strip_prefix("claude.exe.").unwrap_or_default();
        rest.starts_with("new.") || rest.starts_with("old.")
    };
    // Only a finished build is named by its version alone.
    let is_build = |name: &String| {
        let numbers: Vec<_> = name.split('.').collect();
        let is_number = |it: &&str| !it.is_empty() && it.bytes().all(|it| it.is_ascii_digit());
        numbers.len() == 3 && numbers.iter().all(is_number)
    };
    fs::symlink_metadata(format!("{bin}\\claude.exe")).is_err()
        && files_in(&bin).iter().any(is_left_over)
        && files_in(&versions).iter().any(is_build)
}

/// The names of the files directly in a folder; none when it cannot be read.
fn files_in(folder: &str) -> Vec<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(pc) = super::stand_ins::pc() {
        let names = pc["listings"][folder].as_array().into_iter().flatten();
        return names.filter_map(Value::as_str).map(str::to_owned).collect();
    }
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .filter(|entry| entry.file_type().is_ok_and(|it| it.is_file()))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect()
}

fn platform() -> String {
    #[cfg(feature = "stand-ins")]
    if let Some(pc) = super::stand_ins::pc() {
        if let Some(platform) = pc["platform"].as_str() {
            return platform.to_owned();
        }
        if pc["installs"] == true {
            return "win32".to_owned();
        }
    }
    programs::platform().to_owned()
}

fn home() -> PathBuf {
    #[cfg(feature = "stand-ins")]
    if let Some(pc) = super::stand_ins::pc() {
        return pc["home"].as_str().unwrap_or("C:\\Users\\tester").into();
    }
    programs::home()
}

fn is_claude_there() -> bool {
    #[cfg(feature = "stand-ins")]
    if let Some(pc) = super::stand_ins::pc() {
        return pc["claude"].is_string();
    }
    Provider::Claude.program().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_has_each_folder_once_without_quotes() {
        let path = r#"C:\Windows;"C:\Program Files\A" ;; c:\windows;D:\한글;"#;
        assert_eq!(each_once(path), r"C:\Windows;C:\Program Files\A;D:\한글");
        assert_eq!(each_once(";"), "");
    }

    #[test]
    fn on_macos_only_the_folders_that_are_missing_come_after_what_is_there() {
        let path = mac_path("/usr/bin::/usr/local/bin/:/bin", Path::new("/Users/tester"));
        let start = "/usr/bin:/usr/local/bin/:/bin";
        let more = "/Users/tester/.local/bin:/Users/tester/.local/node/bin:/opt/homebrew/bin";
        assert_eq!(path, format!("{start}:{more}"));
    }

    #[test]
    fn a_state_keeps_the_fields_that_are_known_and_is_nothing_with_a_wrong_one() {
        let item = json!({ "at": "t", "status": "done", "version": "1", "more": 1 });
        let state = json!({ "items": { "git": item }, "mode": "auto", "version": 1, "more": 1 });
        let known = r#"{"version":1,"mode":"auto","items":{"git":{"status":"done","version":"1","at":"t"}}}"#;
        assert_eq!(known_state(&state).unwrap().to_string(), known);
        for (name, wrong) in [
            ("version", json!(2)),
            ("mode", json!("other")),
            ("finishedAt", json!(null)),
            ("items", json!([])),
            ("items", json!({ "git": { "status": "done" } })),
            (
                "items",
                json!({ "git": { "status": "done", "at": "t", "version": 1 } }),
            ),
        ] {
            let mut state = state.clone();
            state[name] = wrong;
            assert!(known_state(&state).is_none(), "{state}");
        }
    }

    #[test]
    fn a_switch_is_on_when_a_handler_runs_its_script() {
        let events = json!(["Stop"]);
        let is_on = |settings: Value| has_handler(&settings, &events, "C:\\Users\\A/b/news.mjs");
        let ours = json!([{ "hooks": [{ "args": ["c:/users/a/B/news.mjs"] }] }]);
        let others = json!([{ "hooks": [{ "args": ["other.mjs", 1] }, 2] }, 3]);
        assert!(is_on(json!({ "hooks": { "Stop": ours } })));
        assert!(is_on(
            json!({ "hooks": { "Stop": null, "Elsewhere": ours } })
        ));
        assert!(!is_on(json!({ "hooks": { "Stop": others } })));
        assert!(!is_on(json!({ "hooks": { "Stop": 1, "Elsewhere": ours } })));
        assert!(!is_on(json!({ "hooks": [ours] })));
        assert!(!is_on(json!({})));
    }
}
