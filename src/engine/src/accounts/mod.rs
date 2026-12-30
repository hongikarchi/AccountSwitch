//! The accounts of Claude Code and Codex CLI: the list, signing in, switching, usage, and auto switch
//! (SPEC 2). What holds a login changes only here; what the parts share is in ADR-055.

mod auto_switch;
mod cli_locks;
mod keychain;
mod login_files;
mod low_usage;
mod profiles;
mod renewal;
mod sign_in;
mod signed_out;
#[cfg(feature = "stand-ins")]
mod stand_ins;
mod status;
mod switching;
mod usage;
mod usage_answers;

use std::{
    collections::HashSet,
    error::Error,
    fmt, fs, io,
    path::{Path, PathBuf},
    sync::{Condvar, Mutex, MutexGuard, OnceLock},
    thread,
    time::Duration,
};

use serde_json::{json, Map, Value};

use crate::{
    access::{Refused, INVALID_INPUT, NOT_FOUND},
    data_folder::data_folder,
    javascript::characters,
    programs::Provider,
    routes::{conflict, Answered, Asked},
    setup,
    whole_file::{is_there, write_whole},
};

use auto_switch::AutoSwitch;
use cli_locks::CliLocks;
use low_usage::LowUsage;
use profiles::{is_id, Profiles, DEFAULT};
use sign_in::{SignIn, Way};
use signed_out::SignedOut;
use status::{status, Status, CODEX_IN_FILE, LOGIN_REQUIRED};
use usage::{is_threshold, Row, Usage};

/// Why something was not done.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Failed {
    /// The page knows this code.
    Known(&'static str),
    /// Nobody expected it. Never holds anything of a login.
    Other(String),
}

/// The engine ends: what must not be cut off is not begun any more.
const ENDING: Failed = Failed::Known("ENGINE_ENDS");

impl Failed {
    fn code(&self) -> Option<&'static str> {
        match self {
            Self::Known(code) => Some(code),
            Self::Other(_) => None,
        }
    }
}

impl fmt::Display for Failed {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Known(code) => to.write_str(code),
            Self::Other(text) => to.write_str(text),
        }
    }
}

impl Error for Failed {}

impl From<Failed> for Refused {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Known("PROFILE_NOT_FOUND") => (404, "PROFILE_NOT_FOUND"),
            Failed::Known("INVALID_INPUT") => INVALID_INPUT,
            Failed::Known(code) => conflict(code),
            Failed::Other(text) => {
                eprintln!("{text}");
                (500, "INTERNAL_ERROR")
            }
        }
    }
}

/// Says which file it was.
fn at(path: &Path) -> impl Fn(io::Error) -> Failed + '_ {
    move |error| Failed::Other(format!("{}: {error}", path.display()))
}

/// Writes a login or the list of accounts.
fn write(file: &Path, content: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    stand_ins::next_write(file)?;
    write_whole(file, content)
}

/// How long so many minutes take.
fn minutes(count: u32) -> Duration {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = stand_ins::minutes(count) {
        return given;
    }
    Duration::from_secs(60) * count
}

/// The one of this engine, once it has started.
static ACCOUNTS: OnceLock<Accounts> = OnceLock::new();

/// The locks are taken in this order: `login_lock`, `low_usage`, `state`. The state is held for what
/// the Node engine does in one go, so also while files are written, but never while a program or a service
/// is waited for (only the macOS keychain is one) and never while another part is asked.
struct Accounts {
    /// The app's data folder.
    folder: PathBuf,
    state: Mutex<State>,
    /// Something ended that another thread can wait for.
    changed: Condvar,
    low_usage: Mutex<LowUsage>,
}

struct State {
    profiles: Profiles,
    /// The last one of each service, in the order of their first ones.
    sign_ins: Vec<SignIn>,
    usage: Usage,
    auto_switch: AutoSwitch,
    signed_out: SignedOut,
    /// What one thread is at, and no other may begin.
    turns: HashSet<String>,
    /// Renewals and switches that must not be cut off.
    at_work: usize,
    ended: bool,
}

impl Accounts {
    fn state(&self) -> MutexGuard<'_, State> {
        // One request that fails does not take the others with it.
        self.state.lock().unwrap_or_else(|it| it.into_inner())
    }

    fn told(&self) -> MutexGuard<'_, LowUsage> {
        self.low_usage.lock().unwrap_or_else(|it| it.into_inner())
    }

    /// The state to change what is on the disk, which is over once the engine ends.
    fn change(&self) -> Result<MutexGuard<'_, State>, Failed> {
        let state = self.state();
        match state.ended {
            true => Err(ENDING),
            false => Ok(state),
        }
    }

    fn has_ended(&self) -> bool {
        self.state().ended
    }

    /// The engine does not end before what this gives is dropped, or 9 seconds are over.
    fn begin(&self) -> Result<Working<'_>, Failed> {
        self.change()?.at_work += 1;
        Ok(Working(self))
    }

    /// `None` when another thread had it: this one has waited for that, and what it did is to be looked
    /// at first.
    fn turn(&self, mut state: MutexGuard<State>, name: String) -> Option<Turn<'_>> {
        if state.turns.insert(name.clone()) {
            return Some(Turn {
                accounts: self,
                name,
            });
        }
        let others = |state: &mut State| state.turns.contains(&name);
        drop(self.changed.wait_while(state, others));
        None
    }
}

/// Dropped without holding the state, as the next one too.
struct Working<'a>(&'a Accounts);

impl Drop for Working<'_> {
    fn drop(&mut self) {
        self.0.state().at_work -= 1;
        self.0.changed.notify_all();
    }
}

struct Turn<'a> {
    accounts: &'a Accounts,
    name: String,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.accounts.state().turns.remove(&self.name);
        self.accounts.changed.notify_all();
    }
}

/// Called once, before the first question. An error ends the engine. What takes long goes into a
/// thread.
pub fn start(data_folder: &Path) -> Result<(), Box<dyn Error>> {
    // The window shows the last line.
    let profiles = Profiles::open(&data_folder.join("profiles")).map_err(|error| {
        format!("{error}\n계정 목록 파일(profiles.json)이 망가졌거나 열리지 않습니다. 파일은 그대로 두었습니다.")
    })?;
    let state = State {
        profiles,
        sign_ins: Vec::new(),
        usage: Usage::default(),
        auto_switch: AutoSwitch::default(),
        signed_out: SignedOut::default(),
        turns: HashSet::new(),
        at_work: 0,
        ended: false,
    };
    let accounts = ACCOUNTS.get_or_init(|| Accounts {
        folder: data_folder.to_owned(),
        state: Mutex::new(state),
        changed: Condvar::new(),
        low_usage: Mutex::default(),
    });
    thread::spawn(|| {
        // Before anything is renewed.
        accounts.count_signed_out();
        accounts.check_again_and_again();
    });
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
///
/// A renewal that runs is waited for: its answer holds the only login that still works. A sign-in is
/// ended, for the user cannot finish it any more.
pub fn end() {
    let Some(accounts) = ACCOUNTS.get() else {
        return;
    };
    let mut state = accounts.state();
    state.ended = true;
    state.sign_ins.iter_mut().for_each(SignIn::cancel);
    let is_busy =
        |state: &mut State| state.at_work > 0 || state.sign_ins.iter().any(SignIn::is_busy);
    drop(accounts.changed.wait_while(state, is_busy));
}

/// `--restore-default-login`: what the uninstaller asks for. The login from before the first switch goes
/// back in place, so that the CLIs are left as they were; the accounts stay in the data folder. One
/// service that fails does not stop the other.
pub fn restore_default_login() -> Result<(), Box<dyn Error>> {
    let folder = data_folder()?;
    fs::create_dir_all(&folder)?;
    let root = folder.join("profiles");
    let (mut restored, mut failed) = (Vec::new(), Vec::new());
    if is_there(&root.join("profiles.json"))? {
        let mut profiles = Profiles::open(&root)?;
        for provider in Provider::ALL {
            // One that the user removed is gone: the account in use stays.
            if profiles.selected(provider) == DEFAULT || !profiles.has_default(provider) {
                continue;
            }
            let done = CliLocks::take(provider, None, false, || false).and_then(|locks| {
                let done = switching::select(&mut profiles, provider, DEFAULT, false);
                drop(locks);
                done
            });
            match done {
                Ok(()) => restored.push(provider.id()),
                Err(error) => failed.push(format!("{}: {error}", provider.id())),
            }
        }
    }
    let restored = match restored.is_empty() {
        true => "none".to_owned(),
        false => restored.join(", "),
    };
    println!("AccountSwitch restored: {restored}");
    match failed.is_empty() {
        true => Ok(()),
        false => Err(failed.join("\n").into()),
    }
}

/// `--show-accounts`: the list, and of each account what the files of its CLI say.
pub fn shown(data_folder: &Path) -> Result<Value, Box<dyn Error>> {
    let profiles = Profiles::open(&data_folder.join("profiles"))?;
    let mut rows = Vec::new();
    for provider in Provider::ALL {
        for id in profiles.ids(provider) {
            let row = Row::by_files(&profiles, provider, &id).map(|it| it.row());
            let failed = |_| json!({ "provider": provider.id(), "id": id, "state": "failed" });
            rows.push(row.unwrap_or_else(failed));
        }
    }
    Ok(json!({ "list": profiles.list(), "accounts": rows }))
}

pub fn answer(asked: &mut Asked) -> Answered {
    let area = "/api/v1/accounts";
    if (asked.method, asked.path) == ("GET", "/api/v1/providers") {
        return Ok((200, programs(asked.in_query("installed") == Some("1"))));
    }
    let what = asked.path.strip_prefix(area).ok_or(NOT_FOUND)?;
    let accounts = ACCOUNTS.get().ok_or(NOT_FOUND)?;
    match (asked.method, what) {
        ("GET", "") => Ok((200, accounts.state().profiles.list())),
        ("GET", "/usage") => {
            let forced = asked.in_query("refresh") == Some("1");
            let rows = accounts.usage_of_all(forced)?;
            accounts.update_low_usage();
            let signed_out = accounts.signed_out(&rows);
            let state = accounts.state();
            let mut answer = json!({
                "settings": state.settings()?.row(),
                "accounts": rows.iter().map(Row::row).collect::<Vec<_>>(),
                "autoSwitch": state.auto_switch.row(),
            });
            if let Some(signed_out) = signed_out {
                answer["signedOut"] = signed_out;
            }
            Ok((200, answer))
        }
        ("GET", "/login") => Ok((200, accounts.state().sign_in_rows())),
        ("POST", _) => accounts.change_by(what, asked),
        _ => Err(NOT_FOUND),
    }
}

/// Whether Claude Code and Codex CLI are there, and signed in.
fn programs(only_installed: bool) -> Value {
    let about = |provider: Provider| {
        let is_there = provider.program().is_some();
        let mut about = json!({ "id": provider.id(), "installed": is_there });
        // The 계정 tab offers 고치기.
        if provider == Provider::Claude && setup::claude_update_stuck() {
            about["stuck"] = true.into();
        }
        if !only_installed {
            if let Value::Object(status) = status(provider, None).fields() {
                about
                    .as_object_mut()
                    .into_iter()
                    .for_each(|it| it.extend(status.clone()));
            }
        }
        about
    };
    // Each asks its program.
    let both = thread::scope(|scope| {
        let both = Provider::ALL.map(|provider| scope.spawn(move || about(provider)));
        both.map(|it| it.join().unwrap_or_default())
    });
    json!(both)
}

impl Accounts {
    fn change_by(&'static self, what: &str, asked: &mut Asked) -> Answered {
        let known = [
            "",
            "/usage-settings",
            "/remove",
            "/order",
            "/rename",
            "/select",
            "/login-command",
            "/login",
            "/login/code",
            "/login/cancel",
            "/logout",
        ];
        if !known.contains(&what) {
            return Err(NOT_FOUND);
        }
        let body = asked.json()?;
        if what == "/usage-settings" {
            return self.set_usage_settings(&body);
        }
        let more: (&[_], &[_]) = match what {
            "" => (&["label"], &[]),
            "/remove" => (&["id", "deleteLocalData"], &[]),
            "/order" => (&["ids"], &[]),
            "/rename" => (&["id", "label"], &[]),
            "/login/code" => (&["code"], &[]),
            "/login/cancel" => (&[], &[]),
            "/login" | "/logout" => (&["id"], &["browser"]),
            _ => (&["id"], &[]),
        };
        let required = [&["provider"], more.0].concat();
        let given = fields(&body, &required, more.1).ok_or(INVALID_INPUT)?;
        let provider = Provider::ALL
            .into_iter()
            .find(|it| given["provider"] == it.id());
        let provider = provider.ok_or(INVALID_INPUT)?;
        let text = |name: &str| given[name].as_str().ok_or(INVALID_INPUT);
        match what {
            "" => {
                let label = text("label")?;
                Ok((201, self.change()?.profiles.add(provider, label)?))
            }
            "/remove" => {
                let id = text("id")?;
                if !(id == DEFAULT || is_id(id)) || given["deleteLocalData"] != true {
                    return Err(INVALID_INPUT);
                }
                self.remove(provider, id)
            }
            "/order" => {
                let ids = given["ids"].as_array().filter(|ids| ids.len() <= 31);
                let ids = ids.and_then(|ids| ids.iter().map(Value::as_str).collect());
                let ids: Vec<_> = ids.ok_or(INVALID_INPUT)?;
                let mut state = self.change()?;
                state.profiles.reorder(provider, &ids)?;
                Ok((200, state.profiles.list()))
            }
            "/rename" => {
                let (id, label) = (text("id")?, text("label")?);
                if characters(label) > 80 {
                    return Err(INVALID_INPUT);
                }
                let mut state = self.change()?;
                state.profiles.rename(provider, id, label)?;
                Ok((200, state.profiles.list()))
            }
            "/select" => {
                self.switch_to(provider, text("id")?)?;
                self.update_low_usage();
                Ok((200, self.state().profiles.list()))
            }
            "/login-command" => {
                let id = text("id")?;
                let state = self.state();
                state.check_idle(provider)?;
                let folder = state.profiles.directory(provider, id)?;
                Ok((200, json!({ "command": sign_in_command(provider, folder) })))
            }
            "/login/code" => {
                let code = text("code")?;
                if characters(code) > 2048 {
                    return Err(INVALID_INPUT);
                }
                Ok((200, self.state().submit_code(provider, code)?))
            }
            "/login/cancel" => Ok((200, self.state().cancel_sign_in(provider))),
            _ => {
                let id = text("id")?;
                let browser = given.get("browser").map_or(Some(false), Value::as_bool);
                let way = match (what, browser.ok_or(INVALID_INPUT)?) {
                    ("/logout", _) => Way::Logout,
                    (_, true) => Way::Browser,
                    (_, false) => Way::Address,
                };
                let mut state = self.change()?;
                state.check_idle(provider)?;
                let folder = state.profiles.directory(provider, id)?;
                // Signing out the account in use would sign out the terminal and VS Code.
                if way == Way::Logout && folder.is_none() {
                    return Err(conflict("PROFILE_ACTIVE"));
                }
                Ok((202, self.sign_in(&mut state, provider, id, folder, way)?))
            }
        }
    }

    fn set_usage_settings(&'static self, body: &Value) -> Answered {
        let given = fields(body, &[], &["autoSwitch", "threshold"]).ok_or(INVALID_INPUT)?;
        let auto_switch = given
            .get("autoSwitch")
            .map(|it| it.as_bool().ok_or(INVALID_INPUT));
        let threshold = given.get("threshold").map(|it| {
            let threshold = it.as_f64().filter(|it| is_threshold(*it));
            threshold.ok_or(INVALID_INPUT)
        });
        let (auto_switch, threshold) = (auto_switch.transpose()?, threshold.transpose()?);
        let state = self.change()?;
        let mut settings = state.settings()?;
        settings.auto_switch = auto_switch.unwrap_or(settings.auto_switch);
        settings.threshold = threshold.unwrap_or(settings.threshold);
        state.save_settings(&settings)?;
        drop(state);
        self.update_low_usage();
        if settings.auto_switch {
            // Not only within the minute.
            thread::spawn(|| self.check());
        }
        Ok((200, json!({ "settings": settings.row() })))
    }

    /// Only an account that is signed out and not in use is removed.
    fn remove(&self, provider: Provider, id: &str) -> Answered {
        let folder = {
            let state = self.state();
            state.check_idle(provider)?;
            state.profiles.directory(provider, id)?
        };
        let folder = folder.ok_or(conflict("PROFILE_ACTIVE"))?;
        if !matches!(status(provider, Some(&folder)), Status::Not(LOGIN_REQUIRED)) {
            return Err(conflict("PROFILE_LOGOUT_REQUIRED"));
        }
        let mut state = self.change()?;
        state.check_idle(provider)?;
        state.profiles.remove(provider, id)?;
        Ok((200, state.profiles.list()))
    }
}

impl State {
    fn check_idle(&self, provider: Provider) -> Result<(), Failed> {
        match self.is_signing_in(provider) {
            true => Err(Failed::Known("PROFILE_IN_USE")),
            false => Ok(()),
        }
    }
}

/// An object that has these fields, and no other than those that it may have too.
fn fields<'a>(
    value: &'a Value,
    required: &[&str],
    optional: &[&str],
) -> Option<&'a Map<String, Value>> {
    let fields = value.as_object()?;
    let is_whole = required.iter().all(|name| fields.contains_key(*name));
    let mut names = fields.keys().map(String::as_str);
    let is_known = names.all(|name| required.contains(&name) || optional.contains(&name));
    (is_whole && is_known).then_some(fields)
}

/// What signs the account in by hand: for PowerShell on Windows, else for the shell of the terminal.
fn sign_in_command(provider: Provider, folder: Option<PathBuf>) -> String {
    let quoted = |path: &Path| {
        let quote = if cfg!(windows) { "''" } else { "'\\''" };
        format!("'{}'", path.to_string_lossy().replace('\'', quote))
    };
    let program = quoted(&provider.program().unwrap_or_default());
    let arguments = match provider {
        Provider::Claude => "auth login --claudeai".to_owned(),
        Provider::Codex => {
            let [option, in_file] = CODEX_IN_FILE;
            format!("login {option} '{in_file}' {option} 'forced_login_method=\"chatgpt\"'")
        }
    };
    let variable = status::folder_variable(provider);
    let folder = folder.map(|it| quoted(&it));
    match (cfg!(windows), folder) {
        (true, Some(folder)) => format!("$env:{variable}={folder}; & {program} {arguments}"),
        (true, None) => format!("& {program} {arguments}"),
        (false, Some(folder)) => format!("{variable}={folder} {program} {arguments}"),
        (false, None) => format!("{program} {arguments}"),
    }
}

/// The setup turned the notice about a short account on or off (SPEC 3.11). Called without holding
/// anything that `setup::low_usage_notice` needs, which is asked here.
pub fn low_usage_turned() {
    if let Some(accounts) = ACCOUNTS.get() {
        accounts.update_low_usage();
    }
}
