//! What the setup knows of this computer without a check, what it keeps in the data folder, and the
//! facts of `setup-manifest/` that `build.rs` put in.

use std::{
    env,
    ffi::{OsStr, OsString},
    fs::{self, FileType},
    io,
    path::{Path, PathBuf},
    sync::{Mutex, Once, OnceLock},
    time::Duration,
};

use serde_json::{json, Value};

use super::{
    asked_check,
    check::stuck_update,
    install::{self, switches},
};
use crate::{
    json,
    programs::{self, Provider},
    running::{of_system, output_of},
    whole_file::write_whole,
};

/// Made by `build.rs` (ADR-063). It is read again each time, which takes no time: the engine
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
    if cfg!(target_os = "macos") {
        let path = env::var_os("PATH").unwrap_or_default();
        // SPEC 3.12: from the start, so the accounts find a `codex` that asks for `node`.
        let home = programs::home();
        env::set_var("PATH", mac_path(&path.to_string_lossy(), &home));
        START_PATH.get_or_init(|| path);
    }
}

pub fn data_folder() -> &'static Path {
    DATA_FOLDER.get().expect("the engine started")
}

/// macOS: the PATH that a new terminal has, from which the engine was started.
pub fn start_path() -> &'static OsStr {
    START_PATH.get().map_or(OsStr::new(""), OsString::as_os_str)
}

/// The file that tells the PC program that a run goes on, also with the window hidden (SPEC 3.4). It is
/// empty: only that it is there means something.
pub fn mark_run(goes_on: bool) -> io::Result<()> {
    let file = data_folder().join("setup-running");
    if goes_on {
        return fs::write(file, "");
    }
    match fs::remove_file(file) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

pub fn facts() -> Value {
    serde_json::from_str(FACTS).expect("made by build.rs")
}

/// The items for a system, and their groups; for one that the setup does not know, everything.
pub fn catalog(facts: &mut Value, platform: &str) -> Value {
    let catalogs = &mut facts["catalogs"];
    let known = catalogs.get(platform).is_some();
    catalogs[if known { platform } else { "other" }].take()
}

/// As `SetupService.overview`.
pub fn overview() -> Value {
    let platform = platform();
    // Once per engine, so that the wizard does not open because of a PATH from before an install.
    static PATH_READ: Once = Once::new();
    PATH_READ.call_once(read_registry_path);
    let mut facts = facts();
    let known = facts["catalogs"].get(&platform).is_some();
    let (state_file, state) = state_in(&state_file());
    let state_file_exists = state_file != "missing";
    let claude_installed = is_claude_there();
    json!({
        "platform": platform,
        "supported": known,
        "catalog": catalog(&mut facts, &platform),
        "lastCheck": asked_check::last(),
        "state": state,
        "stateFile": state_file,
        "runActive": install::is_active(),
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
pub fn each_once(path: &str) -> String {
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
pub fn mac_path(start: &str, home: &Path) -> String {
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

fn state_file() -> PathBuf {
    data_folder().join("setup-state.json")
}

/// Writes down what a check found, beside what is known of other items, as `recordCheck` of
/// `state.ts`.
pub fn record(report: &Value) -> io::Result<()> {
    let finished = Some(&report["finishedAt"]);
    change_state(&state_file(), "check", finished, |items| {
        add_results(items, report)
    })
}

fn add_results(items: &mut Value, report: &Value) {
    for result in report["results"].as_array().into_iter().flatten() {
        let item = &mut items[result["id"].as_str().unwrap_or_default()];
        *item = json!({ "status": result["status"] });
        if result["foundVersion"]
            .as_str()
            .is_some_and(|it| !it.is_empty())
        {
            item["version"] = result["foundVersion"].clone();
        }
        item["at"] = report["finishedAt"].clone();
    }
}

/// After an item of a run: keeps what is known of the others, and the run has not finished yet.
pub fn record_item(mode: &str, id: &str, entry: Value) -> io::Result<()> {
    change_state(&state_file(), mode, None, |items| items[id] = entry)
}

pub fn finish_state(mode: &str, at: &Value) -> io::Result<()> {
    change_state(&state_file(), mode, Some(at), |_| ())
}

fn change_state(
    file: &Path,
    mode: &str,
    finished: Option<&Value>,
    change: impl FnOnce(&mut Value),
) -> io::Result<()> {
    // A check can end in the middle of a run, and neither may lose what the other wrote.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap();
    let (_, mut state) = state_in(file);
    let mut items = state.get_mut("items").map_or(json!({}), Value::take);
    change(&mut items);
    let mut state = json!({ "version": 1, "mode": mode });
    if let Some(at) = finished {
        state["finishedAt"] = at.clone();
    }
    state["items"] = items;
    write_whole(file, &(json::pretty(&state) + "\n"))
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
    let settings = settings.ok().and_then(|it| switches::parse(&it));
    let ours = facts()["switches"][switch].take();
    let script = ours["script"].as_str().unwrap_or_default();
    let script = format!("{}/{script}", home.join(".claude/skills").display());
    settings.is_some_and(|it| takes_hooks(&it, &ours["events"]) && has_hooks(&it, &script))
}

/// Whether the lists that our handlers go into have the form that we know.
pub fn takes_hooks(settings: &Value, events: &Value) -> bool {
    let hooks = &settings["hooks"];
    let mut lists = events.as_array().into_iter().flatten();
    let is_known = |list: &Value| list.is_array() || list.is_null();
    hooks.is_null()
        || hooks.is_object() && lists.all(|event| is_known(&hooks[event.as_str().unwrap_or("")]))
}

/// Whether a handler runs this script of ours.
pub fn has_hooks(settings: &Value, script: &str) -> bool {
    let plain = |path: &str| path.replace('\\', "/").to_lowercase();
    let script = plain(script);
    let is_ours = |argument: &Value| argument.as_str().is_some_and(|it| plain(it) == script);
    let each = |list: &Value| list.as_array().cloned().unwrap_or_default();
    let hooks = settings["hooks"].as_object().into_iter().flatten();
    hooks
        .flat_map(|(_, list)| each(list))
        .flat_map(|group| each(&group["hooks"]))
        .any(|handler| each(&handler["args"]).iter().any(is_ours))
}

/// Whether Claude Code is missing only because its update stopped midway (SPEC 3.10).
pub fn is_claude_stuck() -> bool {
    platform() == "win32" && !is_claude_there() && stuck_update(&home().to_string_lossy()).is_some()
}

/// The names of what is directly in a folder and of this kind; none when it cannot be read.
pub fn names_in(folder: &str, is_kind: fn(&FileType) -> bool) -> Vec<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(pc) = super::stand_ins::pc() {
        let names = pc["listings"][folder].as_array().into_iter().flatten();
        return names.filter_map(Value::as_str).map(str::to_owned).collect();
    }
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .filter(|entry| entry.file_type().is_ok_and(|it| is_kind(&it)))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect()
}

pub fn platform() -> String {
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

pub fn home() -> PathBuf {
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
    fn a_check_and_a_run_that_write_at_once_keep_what_the_other_wrote() {
        let name = format!("accountswitch-state-{}.json", std::process::id());
        let file = env::temp_dir().join(name);
        let entry = json!({ "status": "done", "at": "t" });
        let ids = |of: &str| (0..20).map(|it| format!("{of}-{it}")).collect::<Vec<_>>();
        std::thread::scope(|threads| {
            for (mode, of) in [("check", "checked"), ("auto", "installed")] {
                let (file, entry) = (&file, &entry);
                threads.spawn(move || {
                    for id in ids(of) {
                        change_state(file, mode, None, |items| items[id] = entry.clone()).unwrap();
                    }
                });
            }
        });
        let (_, state) = state_in(&file);
        fs::remove_file(&file).unwrap();
        for id in [ids("checked"), ids("installed")].concat() {
            assert_eq!(state["items"][&id], entry, "{id}");
        }
    }

    #[test]
    fn a_switch_is_on_when_a_handler_runs_its_script() {
        let events = json!(["Stop"]);
        let is_on = |settings: Value| {
            let script = "C:\\Users\\A/b/news.mjs";
            takes_hooks(&settings, &events) && has_hooks(&settings, script)
        };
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

    /// The item of the setup has them as well: on macOS the user's own first, where it installs.
    #[test]
    fn the_setup_looks_for_paseo_in_the_same_folders() {
        let facts = facts();
        let items = facts["catalogs"][platform()]["items"].as_array().unwrap();
        let check = &items.iter().find(|item| item["id"] == "paseo").unwrap()["check"];
        let mut folders = vec![&check["path"]];
        folders.extend(check["orPaths"].as_array().unwrap());
        if !cfg!(windows) {
            folders.reverse();
        }
        let folders = folders.iter().map(|path| {
            let path = path
                .as_str()
                .unwrap()
                .replace("%HOME%", &programs::home().to_string_lossy());
            let path = path.replace(
                "%LOCALAPPDATA%",
                &programs::local_app_data().to_string_lossy(),
            );
            let programs = programs::variable("ProgramFiles").unwrap_or_default();
            let path = path.replace("%ProgramFiles%", &programs.to_string_lossy());
            PathBuf::from(path).parent().unwrap().to_owned()
        });
        assert!(folders.eq(programs::paseo_folders()));
    }
}
