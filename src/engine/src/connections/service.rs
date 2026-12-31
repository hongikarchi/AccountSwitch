//! What the three connections do alike (SPEC 8.7): a service's own program signs in through the
//! browser and keeps the login. Here it is started, only what the service names is read from it, and
//! its state is told. No token is kept, written, logged or answered.

use std::{
    process::Command,
    sync::{Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Map, Value};

use super::{
    find::{temporary_folder, Launch},
    git_settings::{self, read_account},
};
use crate::running::{environment_without, run, Cancel, Ended, Run};

/// What the page has a text for.
pub type Code = &'static str;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    Missing,
    Disconnected,
    Connected,
    Expired,
    Unknown,
}

impl State {
    /// As the page names it.
    pub fn id(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Disconnected => "disconnected",
            Self::Connected => "connected",
            Self::Expired => "expired",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Status {
    pub state: State,
    /// The account's name.
    pub login: Option<String>,
    pub reason: Option<Code>,
    /// The last sign-in as the page sees it.
    pub job: Option<Map<String, Value>>,
    /// A setting of git is missing on this computer (GitHub).
    pub git_incomplete: bool,
}

impl Status {
    pub const fn of(state: State) -> Self {
        Self {
            state,
            login: None,
            reason: None,
            job: None,
            git_incomplete: false,
        }
    }

    pub fn unknown(reason: Code) -> Self {
        Self {
            reason: Some(reason),
            ..Self::of(State::Unknown)
        }
    }

    /// What the page gets.
    pub fn answer(self) -> Value {
        let mut answer = json!({ "state": self.state.id() });
        if let Some(login) = self.login {
            answer["login"] = login.into();
        }
        if let Some(reason) = self.reason {
            answer["reason"] = reason.into();
        }
        if let Some(job) = self.job {
            answer["job"] = job.into();
        }
        if self.git_incomplete {
            answer["git"] = "incomplete".into();
        }
        answer
    }
}

pub struct Codes {
    pub unavailable: Code,
    pub busy: Code,
    pub not_connected: Code,
    pub login_failed: Code,
    pub login_timeout: Code,
    pub logout_failed: Code,
    pub status_failed: Code,
}

/// What one service has of its own.
pub struct Service {
    pub codes: Codes,
    /// Its program, or `None` when it is missing.
    pub find: fn() -> Option<Launch>,
    /// The variables of the engine that its program does not get, and what it gets besides.
    pub without: &'static [&'static str],
    pub with: &'static [(&'static str, &'static str)],
    /// Whether the files of the folder it runs in would change what it does.
    pub in_temporary_folder: bool,

    /// Asks for the state, and what the exit code, the output and the errors say of it.
    pub state: &'static [&'static str],
    pub state_limit: Duration,
    pub read_state: fn(Option<i32>, &str, &str) -> Status,

    pub login: &'static [&'static str],
    pub login_limit: Duration,
    /// Whether the page shows the time left.
    pub shows_limit: bool,
    /// Takes the code or the address of the sign-in from what was printed so far.
    pub read_login: fn(&str, &mut Map<String, Value>),
    /// Why a sign-in failed, when what was printed says more than that it did.
    pub login_failure: fn(&str) -> Option<Code>,
    /// Whether the state says how a sign-in ended, whatever the exit code.
    pub judged_by_state: bool,
    /// It prints one of these, here in small letters, when the login is saved. It has a few seconds
    /// to end then.
    pub saved: &'static [&'static str],
    /// What runs after a sign-in. That it fails changes nothing.
    pub after_login: Option<&'static [&'static str]>,
    /// Tells whose login it is, for the settings of git.
    pub git_account: Option<&'static [&'static str]>,

    pub logout: &'static [&'static str],
    /// Whether the account's name comes after that.
    pub logout_names_login: bool,
}

/// How much is read of a short command, and of a sign-in.
const MOST_OUTPUT: usize = 64 * 1024;
const MOST_OF_LOGIN: usize = 16 * 1024;
const SHORT_LIMIT: Duration = Duration::from_secs(20);
const ACCOUNT_LIMIT: Duration = Duration::from_secs(15);
/// How long a program may still run once it has said that the login is saved.
const AFTER_SAVED: Duration = Duration::from_secs(5);

/// Why a sign-in was ended before it ended itself. The first reason stays.
#[derive(Clone, Copy, PartialEq)]
enum Stopped {
    Cancelled,
    Timeout,
    Saved,
}

/// A sign-in: the one that runs, or the last one.
struct Job {
    number: u64,
    running: bool,
    /// What the page sees of it.
    shown: Map<String, Value>,
    stopped: Option<Stopped>,
    cancel: Cancel,
    /// Its program said that the login is saved, and has not ended yet.
    saved: bool,
}

impl Job {
    fn stop(&mut self, why: Stopped) {
        if self.running && self.stopped.is_none() {
            self.stopped = Some(why);
            self.cancel.cancel();
        }
    }
}

struct Now {
    job: Option<Job>,
    /// The state when it was last asked for.
    last: Status,
    logging_out: bool,
    /// How many questions are being answered.
    asked: usize,
    /// The engine ends: nothing is begun any more.
    ending: bool,
}

impl Now {
    fn is_running(&self) -> bool {
        self.job.as_ref().is_some_and(|job| job.running)
    }

    fn is_busy(&self) -> bool {
        self.is_running() || self.logging_out
    }

    /// This state with the sign-in.
    fn with_job(&self, status: Status) -> Status {
        Status {
            job: self.job.as_ref().map(|job| job.shown.clone()),
            ..status
        }
    }

    fn last(&self) -> Status {
        self.with_job(self.last.clone())
    }

    fn stop(&mut self) {
        if let Some(job) = &mut self.job {
            job.stop(Stopped::Cancelled);
        }
    }
}

/// One that is being answered. It is over when this is dropped, also by a panic.
struct Question<'a>(&'a Connection);

impl Drop for Question<'_> {
    fn drop(&mut self) {
        // After a panic that held the lock nobody waits for it either, and a second panic here would
        // end the engine.
        if let Ok(mut now) = self.0.now.lock() {
            now.asked -= 1;
        }
        self.0.changed.notify_all();
    }
}

/// One service and its sign-in. It is there for as long as the engine.
pub struct Connection {
    service: Service,
    now: Mutex<Now>,
    /// A sign-in has ended, or a question was answered.
    changed: Condvar,
}

impl Connection {
    pub const fn to(service: Service) -> Self {
        Self {
            service,
            now: Mutex::new(Now {
                job: None,
                last: Status::of(State::Unknown),
                logging_out: false,
                asked: 0,
                ending: false,
            }),
            changed: Condvar::new(),
        }
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap()
    }

    /// Waits for as long as this is so.
    fn wait_while(&self, mut so: impl FnMut(&Now) -> bool) -> MutexGuard<'_, Now> {
        let waited = self.changed.wait_while(self.now(), |now| so(now));
        waited.unwrap()
    }

    /// Answers a question; `wait_for_end` waits for it.
    pub fn while_asked<T>(&self, answer: impl FnOnce() -> T) -> T {
        self.now().asked += 1;
        let _question = Question(self);
        answer()
    }

    /// Stops a sign-in that runs, and begins nothing more.
    pub fn end(&self) {
        let mut now = self.now();
        now.ending = true;
        now.stop();
    }

    /// Waits for the sign-in that was stopped, and for what is being answered. A program that is asked
    /// for the state can be renewing its login, and git be writing its settings: cut off there, the
    /// one is signed out and the other finds its file locked. Whoever calls this has a limit.
    pub fn wait_for_end(&self) {
        drop(self.wait_while(|now| now.is_running() || now.asked > 0));
    }

    fn command(&self, launch: &Launch, arguments: &[&str]) -> Command {
        let mut command = launch.command();
        environment_without(&mut command, self.service.without)
            .envs(self.service.with.iter().copied())
            .args(arguments);
        if self.service.in_temporary_folder {
            command.current_dir(temporary_folder());
        }
        command
    }

    /// Runs a short command. One that cannot be started, or takes too long, has no exit code.
    fn run(&self, launch: &Launch, arguments: &[&str], limit: Duration) -> Ended {
        run(&mut self.command(launch, arguments), limit, MOST_OUTPUT).unwrap_or_default()
    }

    fn ask(&self, launch: &Launch) -> Status {
        let service = &self.service;
        let ended = self.run(launch, service.state, service.state_limit);
        (service.read_state)(ended.code, &ended.output, &ended.errors)
    }

    /// The state without git's settings. It is not asked for while a sign-in or a sign-out runs: then
    /// it is the last one.
    fn state(&self) -> Status {
        let Some(launch) = (self.service.find)() else {
            return self.now().with_job(Status::of(State::Missing));
        };
        let now = self.now();
        if now.is_busy() || now.ending {
            return now.last();
        }
        drop(now);
        let mut status = self.ask(&launch);
        let mut now = self.now();
        // The name stays with an unknown state, so that it does not look signed out.
        if status.state == State::Unknown && status.login.is_none() {
            status.login.clone_from(&now.last.login);
        }
        now.last = status;
        now.last()
    }

    pub fn status(&self) -> Status {
        let status = self.state();
        if self.service.git_account.is_none() || status.state != State::Connected {
            return status;
        }
        let now = self.now();
        if now.is_busy() || now.ending {
            return status;
        }
        drop(now);
        Status {
            git_incomplete: git_settings::are_incomplete(),
            ..status
        }
    }

    /// The program, for something that cannot be done while a sign-in or a sign-out runs.
    fn idle_program(&self) -> Result<Launch, Code> {
        let codes = &self.service.codes;
        let launch = (self.service.find)().ok_or(codes.unavailable)?;
        if self.now().is_busy() {
            return Err(codes.busy);
        }
        Ok(launch)
    }

    fn login_limit(&self) -> Duration {
        #[cfg(feature = "stand-ins")]
        if let Some(given) = super::stand_ins::login_limit() {
            return given;
        }
        self.service.login_limit
    }

    /// Starts the program's own sign-in. The page asks for the state until it has ended.
    pub fn log_in(&'static self) -> Result<Status, Code> {
        let launch = (self.service.find)().ok_or(self.service.codes.unavailable)?;
        let limit = self.login_limit();
        let mut now = self.now();
        if now.is_busy() || now.ending {
            return Err(self.service.codes.busy);
        }
        let number = now.job.as_ref().map_or(0, |job| job.number + 1);
        let cancel = Cancel::default();
        let mut shown = Map::new();
        shown.insert("state".into(), "running".into());
        if self.service.shows_limit {
            shown.insert("expiresAt".into(), iso(SystemTime::now() + limit).into());
        }
        now.job = Some(Job {
            number,
            running: true,
            shown,
            stopped: None,
            cancel: cancel.clone(),
            saved: false,
        });
        thread::spawn(move || {
            let reason = self.logging_in(number, &launch, limit, cancel);
            self.logged_in(reason);
        });
        Ok(now.last())
    }

    /// Runs the sign-in to its end; why it failed, when it did.
    fn logging_in(
        &'static self,
        number: u64,
        launch: &Launch,
        limit: Duration,
        cancel: Cancel,
    ) -> Option<Code> {
        let service = &self.service;
        let run = Run {
            most: MOST_OF_LOGIN,
            cancel,
            watch: Some(&mut |output, errors| self.saw(number, &printed(output, errors))),
            ..Run::within(limit)
        };
        let ended = run.of(&mut self.command(launch, service.login));
        let ended = ended.unwrap_or_default();

        let mut now = self.now();
        let mut stopped = None;
        if let Some(job) = &mut now.job {
            job.saved = false;
            if ended.timed_out {
                job.stopped = Some(Stopped::Timeout);
            }
            stopped = job.stopped;
        }
        drop(now);
        let in_time = stopped != Some(Stopped::Timeout);
        let reason = || {
            if !in_time {
                return service.codes.login_timeout;
            }
            let seen = printed(ended.output.as_bytes(), ended.errors.as_bytes());
            (service.login_failure)(&seen).unwrap_or(service.codes.login_failed)
        };
        if stopped == Some(Stopped::Cancelled) {
            return None;
        }
        if !service.judged_by_state && !(in_time && ended.code == Some(0)) {
            return Some(reason());
        }
        if let Some(arguments) = service.after_login.filter(|_| in_time) {
            self.run(launch, arguments, SHORT_LIMIT);
        }
        let status = self.ask(launch);
        let state = status.state;
        self.now().last = status;
        if state != State::Connected {
            return Some(reason());
        }
        // The sign-in itself is done, and the page has a button for what is still missing.
        let _ = self.fill_from(launch);
        None
    }

    /// Reads what the program of a sign-in has printed so far.
    fn saw(&'static self, number: u64, seen: &str) {
        let mut now = self.now();
        let Some(job) = now.job.as_mut().filter(|job| job.stopped.is_none()) else {
            return;
        };
        (self.service.read_login)(seen, &mut job.shown);
        if job.saved || !super::text::contains(seen, self.service.saved) {
            return;
        }
        job.saved = true;
        thread::spawn(move || {
            thread::sleep(AFTER_SAVED);
            let mut now = self.now();
            let job = now.job.as_mut();
            if let Some(job) = job.filter(|job| job.number == number && job.saved) {
                job.stop(Stopped::Saved);
            }
        });
    }

    fn logged_in(&self, reason: Option<Code>) {
        let mut now = self.now();
        if let Some(job) = &mut now.job {
            job.running = false;
            let state = match (job.stopped, reason) {
                (Some(Stopped::Cancelled), _) => "cancelled",
                (_, Some(_)) => "failed",
                _ => "succeeded",
            };
            job.shown = Map::new();
            job.shown.insert("state".into(), state.into());
            if let Some(reason) = reason {
                job.shown.insert("reason".into(), reason.into());
            }
        }
        self.changed.notify_all();
    }

    /// Stops a sign-in that runs, and waits until its program is gone.
    pub fn cancel(&self) -> Status {
        let mut now = self.now();
        now.stop();
        let running = |now: &Now| now.job.as_ref().filter(|it| it.running).map(|it| it.number);
        let number = running(&now);
        drop(now);
        let ended = self.wait_while(|now| number.is_some() && running(now) == number);
        ended.last()
    }

    /// The program's own sign-out, on this computer.
    pub fn log_out(&self) -> Result<Status, Code> {
        let (service, codes) = (&self.service, &self.service.codes);
        let launch = self.idle_program()?;
        let status = self.status();
        if status.state == State::Disconnected {
            return Err(codes.not_connected);
        }
        let mut arguments = service.logout.to_vec();
        if service.logout_names_login {
            let login = status.login.as_deref();
            arguments.push(login.ok_or(status.reason.unwrap_or(codes.status_failed))?);
        }
        let mut now = self.now();
        if now.ending {
            return Err(codes.busy);
        }
        now.logging_out = true;
        drop(now);
        let ended = self.run(&launch, &arguments, SHORT_LIMIT);
        self.now().logging_out = false;
        if ended.code != Some(0) {
            return Err(codes.logout_failed);
        }
        Ok(self.status())
    }

    /// Fills in the settings of git that are missing, for the account that is signed in.
    pub fn fill_git(&self) -> Result<Status, Code> {
        let codes = &self.service.codes;
        let launch = self.idle_program()?;
        if self.state().state != State::Connected {
            return Err(codes.not_connected);
        }
        if self.now().ending {
            return Err(codes.busy);
        }
        self.fill_from(&launch)?;
        Ok(self.status())
    }

    fn fill_from(&self, launch: &Launch) -> Result<(), Code> {
        let Some(arguments) = self.service.git_account else {
            return Ok(());
        };
        git_settings::fill(|| {
            let ended = self.run(launch, arguments, ACCOUNT_LIMIT);
            read_account(ended.code, &ended.output)
        })
    }
}

/// Both streams as one text.
fn printed(output: &[u8], errors: &[u8]) -> String {
    let [output, errors] = [output, errors].map(String::from_utf8_lossy);
    format!("{output}\n{errors}")
}

/// A time as `toISOString` of JavaScript writes it.
fn iso(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let (days, second) = (since.as_secs() / 86_400, since.as_secs() % 86_400);
    // Counted from 1 March of the year 0, so that a leap day is the last of its year.
    let days = days + 719_468;
    let (era, day) = (days / 146_097, days % 146_097);
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = era * 400 + year + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        second / 3_600,
        second / 60 % 60,
        second % 60,
        since.subsec_millis()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_is_written_as_today() {
        for (milliseconds, written) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_400_123, "2000-02-29T00:00:00.123Z"),
            (1_798_416_000_007, "2026-12-28T00:00:00.007Z"),
            (4_107_542_399_999, "2100-02-28T23:59:59.999Z"),
        ] {
            let time = UNIX_EPOCH + Duration::from_millis(milliseconds);
            assert_eq!(iso(time), written);
        }
    }

    #[test]
    fn a_question_that_fails_is_not_waited_for() {
        static ASKED: Connection = Connection::to(super::super::github::GITHUB);
        let ask = || ASKED.while_asked(|| panic!("on purpose, for a test"));
        std::panic::catch_unwind(ask).unwrap_err();
        assert_eq!(ASKED.now().asked, 0);
    }

    #[test]
    fn one_that_has_ended_begins_nothing_more() {
        // Its program would be looked for and found, and must not be asked for anything.
        static ENDED: Connection = Connection::to(Service {
            find: || {
                Some(Launch {
                    program: "no-such-program".into(),
                    script: None,
                })
            },
            read_state: |_, _, _| panic!("asked for the state"),
            read_login: |_, _| panic!("signed in"),
            // Should it ask for them after all, it must not come to the real settings of git.
            git_account: None,
            logout_names_login: false,
            ..super::super::github::GITHUB
        });
        ENDED.now().last = Status::of(State::Connected);
        ENDED.end();
        ENDED.wait_for_end();
        let busy = Some("GITHUB_BUSY");
        assert_eq!(ENDED.log_in().err(), busy);
        assert_eq!(ENDED.log_out().err(), busy);
        assert_eq!(ENDED.fill_git().err(), busy);
        let connected = json!({ "state": "connected" });
        assert_eq!(ENDED.cancel().answer(), connected);
        assert_eq!(ENDED.status().answer(), connected);
    }
}
