//! What the checks see of this computer, and how they start a command. Nothing here writes; only the
//! engine's own PATH changes, in memory (SPEC 3.5). A test puts a computer of its own in the place of
//! this one, and every function asks for it first (ADR-061).

use std::{
    env, fs, io,
    path::PathBuf,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[cfg(feature = "stand-ins")]
use serde_json::{json, Value};

use super::super::computer;
#[cfg(feature = "stand-ins")]
use super::super::stand_ins::{self, ask};
use crate::{
    login_lock::hold_unless,
    programs::{self, PaseoCli, Provider},
    running::{environment_without, hidden, Cancel, Ended, Run, LOOK_AGAIN},
};

/// How long a check waits for the lock of an account switch.
const LOCK_LIMIT: Duration = Duration::from_secs(60);

/// A variable that is set to something.
pub fn variable(name: &str) -> Option<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(value) = ask(json!({ "ask": "variable", "name": name })) {
        return value.as_str().map(str::to_owned);
    }
    programs::variable(name).map(|value| value.to_string_lossy().into_owned())
}

/// The engine and the commands it starts find programs here from now on.
pub fn take_path(path: &str) {
    #[cfg(feature = "stand-ins")]
    if ask(json!({ "ask": "takePath", "path": path })).is_some_and(|it| it == true) {
        return;
    }
    env::set_var("PATH", path);
}

/// macOS: the PATH that the engine started with.
pub fn start_path() -> String {
    #[cfg(feature = "stand-ins")]
    if let Some(path) = ask(json!({ "ask": "startPath" })) {
        return path.as_str().unwrap_or_default().to_owned();
    }
    computer::start_path().to_string_lossy().into_owned()
}

/// AccountSwitch's own folder.
pub fn data_folder() -> Option<PathBuf> {
    #[cfg(feature = "stand-ins")]
    if let Some(folder) = ask(json!({ "ask": "dataDirectory" })) {
        return folder.as_str().map(PathBuf::from);
    }
    Some(computer::data_folder().to_owned())
}

/// Also a link that leads nowhere is there: so an alias of the Store looks.
pub fn exists(path: &str) -> bool {
    #[cfg(feature = "stand-ins")]
    if let Some(is_there) = ask(json!({ "ask": "exists", "path": path })) {
        return is_there == true;
    }
    fs::symlink_metadata(path).is_ok()
}

/// The names of the folders directly in a folder; none when it cannot be read.
pub fn folders(path: &str) -> Vec<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(names) = ask(json!({ "ask": "listFolders", "path": path })) {
        return super::texts(&names).map(str::to_owned).collect();
    }
    computer::names_in(path, |it| it.is_dir())
}

/// The names of the files directly in a folder; none when it cannot be read.
pub fn files(path: &str) -> Vec<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(names) = ask(json!({ "ask": "listFiles", "path": path })) {
        return super::texts(&names).map(str::to_owned).collect();
    }
    computer::names_in(path, |it| it.is_file())
}

/// A file, or `None` when it cannot be read.
pub fn read(path: &str) -> Option<Vec<u8>> {
    #[cfg(feature = "stand-ins")]
    if let Some(bytes) = ask(json!({ "ask": "readFile", "path": path })) {
        return stand_ins::bytes(&bytes);
    }
    fs::read(path).ok()
}

/// The same for a file of a project, which can be on a slow drive.
pub fn read_later(path: &str) -> Option<Vec<u8>> {
    #[cfg(feature = "stand-ins")]
    if let Some(bytes) = ask(json!({ "ask": "readFileLater", "path": path })) {
        return stand_ins::bytes(&bytes);
    }
    fs::read(path).ok()
}

/// A file as text, as `toString('utf8')` makes it.
pub fn text(path: &str) -> Option<String> {
    read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// The program of Claude Code or of Codex CLI, when it is there.
pub fn program(provider: Provider) -> Option<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(program) = ask(json!({ "ask": "executable", "provider": provider.id() })) {
        return program.as_str().map(str::to_owned);
    }
    let program = provider.program()?;
    Some(program.to_string_lossy().into_owned())
}

/// Paseo's command line, when Paseo is there.
pub fn paseo() -> Option<PaseoCli> {
    #[cfg(feature = "stand-ins")]
    if let Some(cli) = ask(json!({ "ask": "paseo" })) {
        return stand_ins::paseo_cli(&cli);
    }
    programs::paseo()
}

pub struct Request<'a> {
    pub program: &'a str,
    pub arguments: Vec<&'a str>,
    pub limit: Duration,
    /// Where it runs, when that is not where the engine does.
    pub folder: Option<&'a str>,
    /// More variables for it.
    pub environment: &'a [(&'a str, &'a str)],
}

/// Runs a command to its end. It gets no API key and no folder of another account.
pub fn run(request: &Request, cancel: &Cancel) -> io::Result<Ended> {
    run_without(&[], request, cancel)
}

/// The same, and it does not get these variables either.
pub fn run_without(variables: &[&str], request: &Request, cancel: &Cancel) -> io::Result<Ended> {
    let logins = Provider::ALL.map(Provider::foreign_logins).concat();
    let foreign = [&logins[..], variables].concat();
    #[cfg(feature = "stand-ins")]
    if let Some(environment) = ask(json!({ "ask": "environment" })) {
        return stand_ins::run(request, environment, &foreign, cancel);
    }
    let mut command = hidden(request.program);
    environment_without(&mut command, &foreign)
        .envs(request.environment.iter().copied())
        .args(&request.arguments);
    if let Some(folder) = request.folder {
        command.current_dir(folder);
    }
    let run = Run {
        cancel: cancel.clone(),
        ..Run::within(request.limit)
    };
    run.of(&mut command)
}

/// The lock of an account switch (SPEC 3.7), held until this is dropped. `None` when its turn does
/// not come in time, or it was cancelled: then it is not taken later either.
pub fn lock(cancel: &Cancel) -> Option<Box<dyn Send>> {
    let limit = LOCK_LIMIT;
    #[cfg(feature = "stand-ins")]
    let limit = stand_ins::limit("mcpLockWaitMs").unwrap_or(limit);
    lock_within(limit, cancel)
}

pub fn lock_within(limit: Duration, cancel: &Cancel) -> Option<Box<dyn Send>> {
    let given_up = Cancel::default();
    let (say, said) = mpsc::channel();
    thread::spawn({
        let given_up = given_up.clone();
        // What comes too late goes with the channel.
        move || say.send(turn(&given_up))
    });
    let until = Instant::now() + limit;
    loop {
        match said.recv_timeout(LOOK_AGAIN) {
            Ok(lock) => return lock,
            Err(_) if Instant::now() < until && !cancel.is_cancelled() => {}
            Err(_) => {
                given_up.cancel();
                return None;
            }
        }
    }
}

fn turn(given_up: &Cancel) -> Option<Box<dyn Send>> {
    #[cfg(feature = "stand-ins")]
    if let Some(lock) = stand_ins::lock() {
        return Some(Box::new(lock));
    }
    Some(Box::new(hold_unless(Provider::Claude, given_up)?))
}

/// The items that a test wants checked in place of the catalog's, and whether after an install.
#[cfg(feature = "stand-ins")]
pub fn asked_items() -> Option<(Value, bool)> {
    let mut asked = ask(json!({ "ask": "items" }))?;
    let require_command = asked["requireCommand"] == true;
    Some((asked["items"].take(), require_command))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// So an alias of the Store looks: `py.exe` that is taken for missing gets a second Python.
    #[test]
    fn a_link_that_leads_nowhere_is_there() {
        let folder = env::temp_dir().join(format!("accountswitch-link-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let (link, nowhere) = (folder.join("py.exe"), folder.join("nowhere"));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&nowhere, &link).unwrap();
        // A junction: other links need a right that not everyone has.
        #[cfg(windows)]
        {
            let mut make = hidden("cmd.exe");
            make.args(["/c", "mklink", "/J"]).args([&link, &nowhere]);
            assert!(make.status().unwrap().success());
        }
        assert!(exists(&link.to_string_lossy()));
        assert!(!exists(&nowhere.to_string_lossy()));
        fs::remove_dir(&link)
            .or_else(|_| fs::remove_file(&link))
            .unwrap();
        fs::remove_dir(folder).unwrap();
    }
}
