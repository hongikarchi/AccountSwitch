//! Claude Code's own locks: a folder whose making is the lock, touched while it is held (npm's
//! `proper-lockfile`). Its renewal of a login takes the first two of a folder, its writing of
//! `.claude.json` the third. Holding them keeps a running Claude Code from saving a renewed token of
//! the old account over the new login: under the lock it reads the file again, finds the new login and
//! stops, and uses the new account from its next message (on macOS within about 30 seconds, as it
//! remembers what the keychain said).
//!
//! Codex CLI needs none: before a renewal it reads `auth.json` again and gives up when the account has
//! changed (one that runs keeps its account until it is started again).

use std::{
    ffi::OsString,
    fs::{self, File, FileTimes},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::mpsc::{self, RecvTimeoutError, Sender},
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime},
};

use super::{at, Failed, ENDING};
use crate::programs::{home, Provider};

/// How long to wait for a lock that Claude Code holds: it holds one while it asks its service.
const WAIT: Duration = Duration::from_secs(9);
/// One that was not touched for so long was left by a program that ended while it held it.
const STALE: Duration = Duration::from_secs(60);
const STALE_CONFIG: Duration = Duration::from_secs(10);
const TOUCH: Duration = Duration::from_secs(3);

/// The locks of one login. Dropping it gives them back.
pub struct CliLocks {
    held: Vec<PathBuf>,
    /// Touches them until its other end is gone.
    touching: Option<(Sender<()>, JoinHandle<()>)>,
}

impl CliLocks {
    /// The locks of the login in use (`None`), or of an account's folder. With `tokens_only` not that of
    /// the settings file: held while a service is asked, it would hold up Claude Code's own saving.
    /// Gives up once `ended` says so.
    pub fn take(
        provider: Provider,
        folder: Option<&Path>,
        tokens_only: bool,
        ended: impl Fn() -> bool,
    ) -> Result<Self, Failed> {
        let mut locks = Self {
            held: Vec::new(),
            touching: None,
        };
        if provider == Provider::Codex {
            return Ok(locks);
        }
        let own = folder.map_or_else(|| home().join(".claude"), Path::to_owned);
        let config = folder.map_or_else(home, Path::to_owned);
        let all = [
            (own.join(".oauth_refresh.lock"), STALE),
            (with_lock(own), STALE),
            (with_lock(config.join(".claude.json")), STALE_CONFIG),
        ];
        for (lock, stale) in all.into_iter().take(if tokens_only { 2 } else { 3 }) {
            take_one(&lock, stale, &ended)?;
            locks.held.push(lock);
        }
        let (stop, stopped) = mpsc::channel();
        let held = locks.held.clone();
        let touching = thread::spawn(move || {
            while stopped.recv_timeout(TOUCH) == Err(RecvTimeoutError::Timeout) {
                for lock in &held {
                    // One that is gone is not made again.
                    let _ = touch(lock);
                }
            }
        });
        locks.touching = Some((stop, touching));
        Ok(locks)
    }
}

impl Drop for CliLocks {
    fn drop(&mut self) {
        if let Some((stop, touching)) = self.touching.take() {
            drop(stop);
            let _ = touching.join();
        }
        for lock in self.held.iter().rev() {
            // It may be gone already.
            let _ = fs::remove_dir(lock);
        }
    }
}

fn with_lock(path: PathBuf) -> PathBuf {
    let mut lock = OsString::from(path);
    lock.push(".lock");
    lock.into()
}

fn take_one(lock: &Path, stale: Duration, ended: &impl Fn() -> bool) -> Result<(), Failed> {
    let folder = lock.parent().unwrap_or(lock);
    fs::create_dir_all(folder).map_err(at(folder))?;
    let until = Instant::now() + WAIT;
    loop {
        match fs::create_dir(lock) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            made => return made.map_err(at(lock)),
        }
        // Looked at each time, so that a lock that cannot be read or removed is not tried for ever.
        if Instant::now() > until {
            return Err(Failed::Known("CLI_LOCK_TIMEOUT"));
        }
        if ended() {
            return Err(ENDING);
        }
        let touched = fs::metadata(lock).and_then(|it| it.modified());
        let age = touched
            .ok()
            .and_then(|it| SystemTime::now().duration_since(it).ok());
        if age.is_some_and(|it| it > stale) && fs::remove_dir(lock).is_ok() {
            continue;
        }
        let mut random = [0];
        let _ = getrandom::fill(&mut random);
        thread::sleep(Duration::from_millis(150 + u64::from(random[0])));
    }
}

fn touch(lock: &Path) -> std::io::Result<()> {
    let now = SystemTime::now();
    let times = FileTimes::new().set_accessed(now).set_modified(now);
    open_folder(lock)?.set_times(times)
}

#[cfg(not(windows))]
fn open_folder(folder: &Path) -> std::io::Result<File> {
    File::open(folder)
}

/// Windows opens a folder only when told that it is one, and changes its times only for whom may.
#[cfg(windows)]
fn open_folder(folder: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    let mut options = File::options();
    options
        .access_mode(FILE_WRITE_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    options.open(folder)
}

#[cfg(test)]
mod tests {
    use std::{env, process::id};

    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = env::temp_dir().join(format!("accountswitch-locks-{name}-{}", id()));
        fs::create_dir(&folder).unwrap();
        folder
    }

    fn age(lock: &Path) -> Duration {
        let touched = fs::metadata(lock).unwrap().modified().unwrap();
        SystemTime::now()
            .duration_since(touched)
            .unwrap_or_default()
    }

    fn make_older(lock: &Path, by: Duration) {
        let then = FileTimes::new().set_modified(SystemTime::now() - by);
        open_folder(lock).unwrap().set_times(then).unwrap();
    }

    #[test]
    fn the_locks_are_touched_while_they_are_held_and_gone_afterwards() {
        let folder = folder("touched");
        let locks = CliLocks::take(Provider::Claude, Some(&folder), false, || false).unwrap();
        let own = [
            folder.join(".oauth_refresh.lock"),
            with_lock(folder.clone()),
            folder.join(".claude.json.lock"),
        ];
        assert_eq!(locks.held, own);
        for lock in &own {
            make_older(lock, Duration::from_secs(50));
            assert!(age(lock) > Duration::from_secs(40));
        }
        thread::sleep(TOUCH + Duration::from_millis(500));
        for lock in &own {
            assert!(age(lock) < Duration::from_secs(5));
        }
        drop(locks);
        assert!(own.iter().all(|lock| !lock.exists()));

        let locks = CliLocks::take(Provider::Claude, Some(&folder), true, || false).unwrap();
        assert_eq!(locks.held, own[..2]);
        drop(locks);
        let codex = CliLocks::take(Provider::Codex, Some(&folder), false, || false).unwrap();
        assert!(codex.held.is_empty());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        fs::remove_dir(&folder).unwrap();
    }

    #[test]
    fn a_lock_that_was_left_behind_is_taken_and_one_that_is_held_is_waited_for() {
        let folder = folder("left");
        let own = with_lock(folder.clone());
        fs::create_dir(&own).unwrap();
        make_older(&own, STALE + Duration::from_secs(5));
        drop(CliLocks::take(Provider::Claude, Some(&folder), true, || false).unwrap());
        assert!(!own.exists());

        // The first is given back when the second cannot be had, here because the engine ends.
        fs::create_dir(&own).unwrap();
        let first = folder.join(".oauth_refresh.lock");
        let ended = || {
            assert!(first.exists());
            true
        };
        let given_up = CliLocks::take(Provider::Claude, Some(&folder), true, ended);
        assert!(given_up.is_err());
        assert!(!first.exists() && own.exists());
        fs::remove_dir(&own).unwrap();
        fs::remove_dir(&folder).unwrap();
    }
}
