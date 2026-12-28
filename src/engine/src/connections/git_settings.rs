//! git's settings after a sign-in to GitHub (SPEC 8.6): the name and the e-mail address of commits,
//! only where they are empty, and long paths on Windows. Of git's answers only these values are read,
//! and none is written down.

use std::{path::PathBuf, time::Duration};

use super::{
    find::{program_but, program_files, temporary_folder, Launch},
    service::Code,
    text::{is_github_login, length, trimmed},
};
use crate::{
    json,
    programs::local_app_data,
    running::{hidden, Ended, Run},
};

const LIMIT: Duration = Duration::from_secs(10);
const FAILED: Code = "GIT_SETUP_FAILED";

/// Whose name goes into the commits.
#[derive(Debug, PartialEq)]
pub struct Account {
    pub id: u64,
    pub login: String,
    pub name: String,
}

/// What git says of one setting.
#[derive(Debug, PartialEq)]
pub enum Setting {
    Set(String),
    Unset,
    /// git cannot read its settings.
    Broken,
}

pub struct Settings {
    pub name: Setting,
    pub email: Setting,
    pub long_paths: Setting,
}

impl Settings {
    fn read(git: &Launch) -> Self {
        let get = |key| {
            let ended = run(git, &["config", "--global", "--get", key]);
            read_setting(ended.code, &ended.output)
        };
        Self {
            name: get("user.name"),
            email: get("user.email"),
            long_paths: get("core.longpaths"),
        }
    }

    fn is_broken(&self) -> bool {
        [&self.name, &self.email, &self.long_paths].contains(&&Setting::Broken)
    }

    fn needs_account(&self) -> bool {
        self.name == Setting::Unset || self.email == Setting::Unset
    }

    fn needs_long_paths(&self, windows: bool) -> bool {
        let on = matches!(&self.long_paths, Setting::Set(it) if it.to_lowercase() == "true");
        windows && !on
    }

    /// Whether one is missing. What git cannot read does not count as missing.
    pub fn are_incomplete(&self, windows: bool) -> bool {
        !self.is_broken() && (self.needs_account() || self.needs_long_paths(windows))
    }

    /// The settings to write, or `None` when one could not be read: then none is written.
    pub fn missing(
        &self,
        account: Option<&Account>,
        windows: bool,
    ) -> Option<Vec<(&'static str, String)>> {
        if self.is_broken() {
            return None;
        }
        let mut missing = Vec::new();
        if let Some(Account { id, login, name }) = account {
            if self.name == Setting::Unset {
                missing.push(("user.name", name.clone()));
            }
            if self.email == Setting::Unset {
                // GitHub's own address for it: commits show no personal one.
                let email = format!("{id}+{login}@users.noreply.github.com");
                missing.push(("user.email", email));
            }
        }
        if self.needs_long_paths(windows) {
            missing.push(("core.longpaths", "true".into()));
        }
        Some(missing)
    }
}

/// Whether a setting is missing. Only looks; without git there is none.
pub fn are_incomplete() -> bool {
    find().is_some_and(|git| Settings::read(&git).are_incomplete(cfg!(windows)))
}

/// Fills in what is missing. `account` is asked only when the name or the e-mail address is.
pub fn fill(account: impl FnOnce() -> Option<Account>) -> Result<(), Code> {
    let git = find().ok_or("GIT_UNAVAILABLE")?;
    let settings = Settings::read(&git);
    let needed = settings.needs_account();
    let account = if needed { account() } else { None };
    let missing = settings.missing(account.as_ref(), cfg!(windows));
    for (key, value) in missing.ok_or(FAILED)? {
        if run(&git, &["config", "--global", key, &value]).code != Some(0) {
            return Err(FAILED);
        }
    }
    // Long paths are set without the account too, and that it is missing is said after it.
    if needed && account.is_none() {
        return Err(FAILED);
    }
    Ok(())
}

fn run(git: &Launch, arguments: &[&str]) -> Ended {
    let mut command = git.command();
    command
        .args(arguments)
        .env("GIT_TERMINAL_PROMPT", "0")
        .current_dir(temporary_folder());
    Run::within(LIMIT).of(&mut command).unwrap_or_default()
}

/// git, where the setup wizard looks for it (SPEC 3.3, 3.12), then PATH.
fn find() -> Option<Launch> {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::program("git") {
        return given;
    }
    if cfg!(windows) {
        let under = |folder: PathBuf| folder.join("Git").join("cmd");
        let folders = [program_files(), local_app_data().join("Programs")].map(under);
        return program_but("git", &folders, None).map(Launch::from);
    }
    let brew = ["/opt/homebrew/bin/git", "/usr/local/bin/git"].map(PathBuf::from);
    if let Some(git) = brew.into_iter().find(|it| it.exists()) {
        return Some(git.into());
    }
    // `/usr/bin/git` of a Mac is never run: without Apple's developer tools it opens their install
    // window. The git of the tools themselves is.
    let mac = cfg!(target_os = "macos");
    if let Some(git) = mac.then(of_developer_tools).flatten() {
        return Some(git.into());
    }
    let stub = PathBuf::from("/usr/bin/git");
    program_but("git", &[], mac.then_some(&stub)).map(Launch::from)
}

fn of_developer_tools() -> Option<PathBuf> {
    let mut tools = hidden("/usr/bin/xcode-select");
    tools.arg("-p").current_dir(temporary_folder());
    let ended = Run::within(Duration::from_secs(5)).of(&mut tools).ok()?;
    let folder = trimmed(&ended.output);
    let git = PathBuf::from(folder).join("usr/bin/git");
    (ended.code == Some(0) && !folder.is_empty() && git.exists()).then_some(git)
}

/// `git config --get` ends with 0 and the value, with 1 when there is none.
pub fn read_setting(code: Option<i32>, output: &str) -> Setting {
    match (code, trimmed(output)) {
        (Some(0), "") | (Some(1), _) => Setting::Unset,
        (Some(0), value) => Setting::Set(value.to_owned()),
        _ => Setting::Broken,
    }
}

/// The account in what gh prints of it, or `None` when it is not one.
pub fn read_account(code: Option<i32>, output: &str) -> Option<Account> {
    /// The largest whole number that JavaScript is sure of.
    const MOST: f64 = 9_007_199_254_740_991.0;
    if code != Some(0) {
        return None;
    }
    let said = json::parse(output.as_bytes()).ok()?;
    let id = said.get("id")?.as_f64()?;
    if id.fract() != 0.0 || !(1.0..=MOST).contains(&id) {
        return None;
    }
    let login = said.get("login")?.as_str()?.to_owned();
    let name = match said.get("name") {
        Some(name) if !name.is_null() => trimmed(name.as_str()?),
        _ => "",
    };
    if !is_github_login(&login) {
        return None;
    }
    let odd = |it| it <= '\u{1f}' || it == '\u{7f}';
    let usable = (1..=100).contains(&length(name)) && !name.contains(odd);
    Some(Account {
        id: id as u64,
        name: if usable { name } else { &login }.to_owned(),
        login,
    })
}
