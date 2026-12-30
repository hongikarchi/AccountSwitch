//! One run of installs or updates, in the order of the catalog (SPEC 3.4), as `runner.ts`. It checks
//! each item before and after its steps, and waits for the user after one that failed.

use std::{
    collections::BTreeSet,
    io,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::{
    in_use, mac,
    step::{self, Context},
    windows,
};
use crate::{
    running::Cancel,
    setup::{
        check::{self, iso_now, list, text, texts, versions, Pass},
        computer, log,
        stop::{Stop, INSTALL_FAILED},
    },
};

const ITEM_LIMIT: Duration = Duration::from_secs(15 * 60);
/// How long the current command may go on after a cancel.
const CANCEL_GRACE: Duration = Duration::from_secs(30);
/// For each look at what the newest version is (SPEC 3.13).
const LOOK_LIMIT: Duration = Duration::from_secs(30);
const ELEVATION_HINT: &str =
    "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요.";
const OTHER_VERSION_KEPT: &str = "OTHER_VERSION_KEPT";

/// An install ran for these, and then their own command did not answer: a file alone does not count
/// for them (SPEC 3.4). For as long as the engine runs.
static UNCONFIRMED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// What the user pressed.
pub struct Wanted {
    pub items: Vec<String>,
    /// `check` or `auto`.
    pub mode: String,
    /// The clean-up items among them that the user said yes to (SPEC 3.3).
    pub replace: Vec<String>,
    pub is_update: bool,
}

pub struct Run {
    wanted: Wanted,
    /// Every item of this system.
    catalog: Vec<Value>,
    /// The run as the page gets it. What is written to the log and the files happens while it is held,
    /// so that all three say the same in the same order.
    progress: Mutex<Value>,
    changed: Condvar,
    /// Set at once by a cancel: downloads and a wait for the lock end, and nothing new begins.
    cancel: Cancel,
    /// Set when the current command has had its time after that.
    kill: Cancel,
}

fn check_failed(result: &Value) -> Stop {
    let known = result["message"].as_str();
    let message = known.unwrap_or("지금 상태를 확인하지 못했습니다. 다시 시도해 보세요.");
    Stop::failed("CHECK_FAILED", message)
}

/// Whether a check could not tell what is there.
fn is_unknown(result: &Value) -> bool {
    matches!(text(&result["status"]), "timeout" | "error")
}

fn has_failed_to_write(file: &str, written: io::Result<()>) {
    if let Err(error) = written {
        log::line(&format!("{file} 쓰기 실패: {error}"));
    }
}

impl Run {
    pub fn new(wanted: Wanted, catalog: Vec<Value>) -> Self {
        let ids = catalog.iter().map(|it| text(&it["id"]));
        let ids: Vec<_> = ids
            .filter(|id| wanted.items.iter().any(|it| it == id))
            .collect();
        let items: Vec<_> = ids
            .iter()
            .map(|id| json!({ "id": id, "status": "pending" }))
            .collect();
        let mut progress = json!({ "phase": "running", "mode": wanted.mode });
        if wanted.is_update {
            progress["update"] = true.into();
        }
        progress["cancelling"] = false.into();
        progress["items"] = items.into();
        progress["startedAt"] = json!(iso_now());
        let ids = ids.join(", ");
        let run = Self {
            wanted,
            catalog,
            progress: Mutex::new(progress),
            changed: Condvar::new(),
            cancel: Cancel::default(),
            kill: Cancel::default(),
        };
        let (doing, mode) = (run.doing(), &run.wanted.mode);
        log::line(&format!("--- {doing} 시작 ({mode}): {ids}"));
        has_failed_to_write("setup-running", computer::mark_run(true));
        run.tell(&run.now());
        run
    }

    fn doing(&self) -> &'static str {
        match self.wanted.is_update {
            true => "업데이트",
            false => "설치",
        }
    }

    pub fn progress(&self) -> Value {
        self.now().clone()
    }

    fn now(&self) -> MutexGuard<'_, Value> {
        self.progress.lock().unwrap()
    }

    /// Whether it is not over (SPEC 3.4).
    pub fn is_active(&self) -> bool {
        is_active(&self.now())
    }

    /// Says that something changed, to whom waits here and to a test.
    fn tell(&self, progress: &Value) {
        self.changed.notify_all();
        #[cfg(feature = "stand-ins")]
        crate::setup::stand_ins::ask(json!({ "ask": "progress", "progress": progress }));
        #[cfg(not(feature = "stand-ins"))]
        let _ = progress;
    }

    /// Whether this item failed and the run waits for what the user says; if so, where it is.
    fn waits_for(progress: &Value, id: &str) -> Option<usize> {
        let items = list(&progress["items"]);
        let at = items.iter().position(|it| it["id"] == id)?;
        let waits = progress["phase"] == "waiting" && items[at]["status"] == "failed";
        waits.then_some(at)
    }

    /// `None`, and nothing happens, when the run does not wait for this item.
    pub fn skip(&self, id: &str) -> Option<Value> {
        let mut progress = self.now();
        let at = Self::waits_for(&progress, id)?;
        let item = &mut progress["items"][at];
        item["status"] = "skipped".into();
        item["message"] = "건너뜀".into();
        item["finishedAt"] = json!(iso_now());
        log::line(&format!("{id}: 건너뜀"));
        self.record(item);
        progress["phase"] = "running".into();
        self.tell(&progress);
        Some(progress.clone())
    }

    /// The same.
    pub fn retry(&self, id: &str) -> Option<Value> {
        let mut progress = self.now();
        let at = Self::waits_for(&progress, id)?;
        log::line(&format!("{id}: 다시 시도"));
        progress["items"][at] = json!({ "id": id, "status": "pending" });
        progress["phase"] = "running".into();
        self.tell(&progress);
        Some(progress.clone())
    }

    /// Ends the run after the current command, and that one when it outlasts its time. `None` when the
    /// run is over.
    pub fn cancel(self: &Arc<Self>) -> Option<Value> {
        let mut progress = self.now();
        if !is_active(&progress) {
            return None;
        }
        if !self.cancel.is_cancelled() {
            log::line("--- 취소 요청");
            self.stop_within(limit("cancelGraceMs", CANCEL_GRACE), &mut progress);
        }
        Some(progress.clone())
    }

    /// The engine ends: as a cancel, with a time that fits into what the engine has. The state file is
    /// right from here on, also when the engine goes down before the run is over; the result of the
    /// current item replaces this when it still comes.
    pub fn stop(self: &Arc<Self>, grace: Duration) {
        let mut progress = self.now();
        if !is_active(&progress) {
            return;
        }
        log::line("--- 프로그램을 끝내는 중이라 설치 멈춤");
        let at = iso_now();
        for item in list(&progress["items"]) {
            if matches!(text(&item["status"]), "pending" | "running") {
                let id = text(&item["id"]);
                self.write(id, json!({ "status": "cancelled", "at": at }));
            }
        }
        self.stop_within(grace, &mut progress);
    }

    fn stop_within(self: &Arc<Self>, grace: Duration, progress: &mut Value) {
        self.cancel.cancel();
        progress["cancelling"] = true.into();
        self.tell(progress);
        let kill = self.kill.clone();
        thread::spawn(move || {
            thread::sleep(grace);
            kill.cancel();
        });
    }

    /// Waits until the run is over, and no longer than this.
    pub fn wait(&self, limit: Duration) {
        let is_active = |progress: &mut Value| is_active(progress);
        let waited = self
            .changed
            .wait_timeout_while(self.now(), limit, is_active);
        drop(waited);
    }

    /// Does it all. Called once, in a thread of its own.
    pub fn drive(&self) {
        while let Some(at) = self.next() {
            self.item(at);
        }
        let mut progress = self.now();
        let is_cancelled = self.cancel.is_cancelled();
        let doing = self.doing();
        for item in progress["items"].as_array_mut().into_iter().flatten() {
            if is_cancelled && item["status"] == "pending" {
                item["status"] = "skipped".into();
                item["reason"] = "CANCELLED".into();
                item["message"] = format!("취소해서 {doing}하지 않았습니다.").into();
            }
        }
        let phase = if is_cancelled {
            "cancelled"
        } else {
            "finished"
        };
        let at = json!(iso_now());
        log::line(&format!("--- {doing} 끝 ({phase})"));
        if !self.wanted.is_update {
            let written = computer::finish_state(&self.wanted.mode, &at);
            has_failed_to_write("setup-state.json", written);
        }
        has_failed_to_write("setup-running", computer::mark_run(false));
        progress["phase"] = phase.into();
        progress["cancelling"] = false.into();
        progress["finishedAt"] = at;
        self.tell(&progress);
    }

    /// The place of the item that comes next, once the user has said what to do about one that failed.
    fn next(&self) -> Option<usize> {
        let waits =
            |progress: &mut Value| progress["phase"] == "waiting" && !self.cancel.is_cancelled();
        let progress = self.changed.wait_while(self.now(), waits).unwrap();
        let mut items = list(&progress["items"]).iter();
        let next = items.position(|it| it["status"] == "pending");
        next.filter(|_| !self.cancel.is_cancelled())
    }

    fn item(&self, at: usize) {
        let mut progress = self.now();
        let item = self.item_of(text(&progress["items"][at]["id"]));
        let id = text(&item["id"]);
        let own = &mut progress["items"][at];
        own["status"] = "running".into();
        own["startedAt"] = json!(iso_now());
        if item["mayElevate"] == true {
            own["message"] = ELEVATION_HINT.into();
        }
        log::line(&format!("{id}: 시작"));
        self.tell(&progress);
        drop(progress);

        let done = catch_unwind(AssertUnwindSafe(|| match self.wanted.is_update {
            true => self.update(at, item),
            false => self.install(at, item),
        }));
        let done = done.unwrap_or_else(|_| Err(Stop::unexpected("a thread of the engine failed")));

        let mut progress = self.now();
        let own = &mut progress["items"][at];
        let (status, reason, message) = match done {
            Ok(message) => ("done", None, message),
            Err(stop) => {
                if let Some(why) = stop.unexpected {
                    log::line(&format!("{id}: 뜻밖의 오류: {why}"));
                }
                (stop.status, Some(stop.reason), stop.message)
            }
        };
        let mut line = format!("{id}: {status}");
        own["status"] = status.into();
        let fields = own.as_object_mut().expect("made above");
        fields.shift_remove("message");
        if let Some(reason) = reason {
            line += &format!(" ({reason})");
            fields.insert("reason".to_owned(), reason.into());
        }
        if !message.is_empty() {
            line += &format!(" {message}");
            fields.insert("message".to_owned(), message.into());
        }
        own["finishedAt"] = json!(iso_now());
        log::line(&line);
        self.record(own);
        if status == "failed" && !self.cancel.is_cancelled() {
            progress["phase"] = "waiting".into();
        }
        self.tell(&progress);
    }

    /// Writes down how an item ended.
    fn record(&self, item: &Value) {
        let mut entry = json!({ "status": item["status"] });
        if let Some(version) = item.get("foundVersion") {
            entry["version"] = version.clone();
        }
        entry["at"] = item["finishedAt"].clone();
        self.write(text(&item["id"]), entry);
    }

    /// Not for an update: the file is about what is installed (SPEC 3.9, 3.13).
    fn write(&self, id: &str, entry: Value) {
        if !self.wanted.is_update {
            let written = computer::record_item(&self.wanted.mode, id, entry);
            has_failed_to_write("setup-state.json", written);
        }
    }

    /// Shows which version is there, when a check said so.
    fn found(&self, at: usize, version: &str) {
        if !version.is_empty() {
            let mut progress = self.now();
            progress["items"][at]["foundVersion"] = version.into();
            self.tell(&progress);
        }
    }

    fn item_of(&self, id: &str) -> &Value {
        let mut items = self.catalog.iter();
        let item = items.find(|it| it["id"] == id);
        item.expect("a request names only items of the catalog, and so does an item")
    }

    fn context<'a>(&'a self, item: &'a Value, precheck: &'a Value) -> Context<'a> {
        let mut facts = computer::facts();
        Context {
            item,
            precheck,
            replace: self.wanted.replace.iter().any(|it| item["id"] == **it),
            is_update: self.wanted.is_update,
            pass: Pass::of(
                Vec::new(),
                &mut facts,
                &computer::platform(),
                &Cancel::default(),
            ),
            facts: facts["install"].take(),
            cancel: self.cancel.clone(),
            kill: self.kill.clone(),
            until: Instant::now() + limit("itemTimeoutMs", ITEM_LIMIT),
        }
    }

    /// The newest version over the one that is there, only while nothing uses it (SPEC 3.13). Gives what
    /// the row says when it is done.
    fn update(&self, at: usize, item: &Value) -> Result<String, Stop> {
        let look = || check::again(vec![item.clone()], true).swap_remove(0);
        let precheck = look();
        let before = versions::plain(text(&precheck["foundVersion"]));
        let before = before.filter(|_| precheck["status"] == "installed");
        let before = before.ok_or_else(|| check_failed(&Value::Null))?;
        self.found(at, &before);
        let context = self.context(item, &precheck);
        if !context.pass.is_ours(item) {
            let message = "다른 방법으로 설치되어 있습니다. 설치한 방법으로 업데이트하세요.";
            return Err(Stop::needs_user("OTHER_INSTALL", message));
        }
        let read = |url: &str| {
            let limit = context.left().min(LOOK_LIMIT);
            context.pass.read(url, limit, &context.cancel)
        };
        let update = &item["update"];
        let latest = context.pass.newest_version(update, &before, &read)?;
        if !versions::is_newer(&latest, &before) {
            return Ok("이미 최신 버전".to_owned());
        }
        log::line(&format!("{}: {before} → {latest}", context.id()));
        in_use::stop_if_in_use(&context)?;

        let not_updated = "업데이트하지 못했습니다. 로그를 확인해 보세요.";
        let mut last = Stop::failed("NOT_UPDATED", not_updated);
        for step in list(&update["steps"]) {
            context.go_on()?;
            let outcome = step::run(&context, step)?;
            let after = look();
            let version = versions::plain(text(&after["foundVersion"]));
            let version = version.filter(|it| versions::is_newer(it, &before));
            if let Some(version) = version.filter(|_| after["status"] == "installed") {
                self.found(at, &version);
                let done = format!("업데이트했습니다. 전 버전: {before}");
                return Ok(sentences(&[&done, &outcome.note.unwrap_or_default()]));
            }
            if let Some(stop) = outcome.stop {
                return Err(stop);
            }
            last = if after["status"] == "missing" {
                let message = "업데이트가 끝나지 않아서 프로그램이 실행되지 않습니다. 다시 시도하거나, 건너뛴 뒤 설치를 누르세요.";
                Stop::failed("UPDATE_BROKE", message)
            } else {
                Stop::failed("NOT_UPDATED", not_updated)
            };
        }
        Err(last)
    }

    /// The same for an install.
    fn install(&self, at: usize, item: &Value) -> Result<String, Stop> {
        let id = text(&item["id"]);
        // What it needs that is not in this run is looked at too.
        let outside = texts(&item["dependsOn"]).filter(|id| self.result_of(id).is_none());
        let items = outside.map(|id| self.item_of(id));
        let items = [item].into_iter().chain(items).cloned().collect();
        let is_unconfirmed = UNCONFIRMED.lock().unwrap().contains(id);
        let results = check::again(items, is_unconfirmed);
        let precheck = &results[0];
        self.found(at, text(&precheck["foundVersion"]));
        let context = self.context(item, precheck);
        let status = text(&precheck["status"]);
        if item["check"]["kind"] == "window-control" && context.replace {
            return match status {
                "installed" => self.steps(at, &context),
                _ => Err(check_failed(&Value::Null)),
            };
        }
        if status == "installed" {
            UNCONFIRMED.lock().unwrap().remove(id);
            fix_path(&context);
            return Ok("이미 설치됨".to_owned());
        }
        let waits: Vec<_> = texts(&item["dependsOn"])
            .filter(|id| !self.is_there(id, &results[1..]))
            .map(|id| text(&self.item_of(id)["label"]))
            .collect();
        if !waits.is_empty() {
            let waits = waits.join(", ");
            let message = format!("{waits}이(가) 먼저 있어야 해서 건너뛰었습니다.");
            return Err(Stop::skipped("WAITING_FOR", message));
        }
        if is_unknown(precheck) {
            return Err(check_failed(precheck));
        }
        if status == "version-mismatch" {
            self.may_replace(&context)?;
        }
        self.steps(at, &context)
    }

    /// How an item of this run stands; `None` when it is not in it.
    pub fn result_of(&self, id: &str) -> Option<Value> {
        let progress = self.now();
        let mut items = list(&progress["items"]).iter();
        items.find(|it| it["id"] == id).cloned()
    }

    /// Whether what an item depends on is there. `outside`: what was found of those that are not in
    /// this run.
    fn is_there(&self, id: &str, outside: &[Value]) -> bool {
        match self.result_of(id) {
            Some(own) => own["status"] == "done" || own["reason"] == OTHER_VERSION_KEPT,
            None => {
                let mut outside = outside.iter();
                let result = outside.find(|it| it["id"] == id);
                let status = result.map(|it| text(&it["status"]));
                matches!(status, Some("installed" | "version-mismatch"))
            }
        }
    }

    /// What a user already has stays, unless they asked for this very item (SPEC 3.3).
    fn may_replace(&self, context: &Context) -> Result<(), Stop> {
        let precheck = context.precheck;
        let message = text(&precheck["message"]);
        if precheck["projectsFirst"] == true {
            return Err(Stop::needs_user("PROJECTS_FIRST", message));
        }
        let kind = text(&context.item["check"]["kind"]);
        if matches!(kind, "shared-mcp" | "retired-mcp") {
            let message = format!("{message} 지우려면 확인하세요.");
            return match context.replace {
                true => Ok(()),
                false => Err(Stop::needs_user("REPLACE_NOT_CONFIRMED", message)),
            };
        }
        if self.wanted.mode != "auto" {
            return Ok(());
        }
        let version = in_brackets(precheck);
        let message = format!("이미 다른 버전{version}이 있어서 그대로 뒀습니다.");
        Err(Stop::skipped(OTHER_VERSION_KEPT, message))
    }

    fn steps(&self, at: usize, context: &Context) -> Result<String, Stop> {
        let (item, id) = (context.item, context.id());
        let kind = text(&item["check"]["kind"]);
        let mut last = Stop::failed("INSTALL_FAILED", INSTALL_FAILED);
        for step in list(&item["install"]["steps"]) {
            context.go_on()?;
            let outcome = match step::run(context, step) {
                // It could not start, and the next one may still work.
                Err(stop) if stop.fallback => {
                    log::line(&format!("{id}: {}", stop.reason));
                    last = stop;
                    continue;
                }
                outcome => outcome?,
            };
            if !outcome.ran {
                if let Some(failure) = outcome.failure {
                    log::line(&format!("{id}: 시작하지 못해서 다음 방법으로 넘어갑니다."));
                    last = failure;
                }
                continue;
            }
            let after = check::again(vec![item.clone()], true).swap_remove(0);
            self.found(at, text(&after["foundVersion"]));
            let status = text(&after["status"]);
            if kind == "window-control" && context.replace {
                return match status {
                    "missing" => Ok(
                        "빠른 연결을 제거했습니다. 이미 열린 창에는 종료할 때까지 남습니다."
                            .to_owned(),
                    ),
                    _ => Err(Stop::failed(
                        "CONTROL_REMOVE",
                        "빠른 연결 제거를 확인하지 못했습니다.",
                    )),
                };
            }
            // Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
            if kind == "retired-mcp" && status == "version-mismatch" {
                let message = "남은 연결이 있습니다. 다시 정리해 주세요.";
                return Err(Stop::failed("MCP_FAILED", message));
            }
            // What a project leans on was left on purpose: the row says what to do there (SPEC 3.3).
            let left = text(&after["message"]);
            let left = (after["projectsFirst"] == true).then_some(left);
            let left = left.unwrap_or_default();
            if status == "installed" || !left.is_empty() {
                UNCONFIRMED.lock().unwrap().remove(id);
                fix_path(context);
                let note = outcome.note.unwrap_or_default();
                return Ok(sentences(&[&note, restart_note(context), left]));
            }
            UNCONFIRMED.lock().unwrap().insert(id.to_owned());
            if let Some(stop) = outcome.stop {
                return Err(stop);
            }
            // Not knowing is no reason to run a second installer on top (SPEC 3.4).
            if is_unknown(&after) {
                return Err(check_failed(&after));
            }
            last = if status == "version-mismatch" {
                let version = in_brackets(&after);
                let message = format!("설치했지만 다른 버전{version}이 먼저 잡힙니다.");
                Stop::failed("VERSION_MISMATCH", message)
            } else {
                let message = "설치가 끝났는데 프로그램을 찾지 못했습니다. 로그를 확인해 보세요.";
                let not_found = Stop::failed("NOT_DETECTED", message);
                outcome.failure.unwrap_or(not_found)
            };
        }
        Err(last)
    }
}

fn is_active(progress: &Value) -> bool {
    matches!(text(&progress["phase"]), "running" | "waiting")
}

/// The usual time, or the one that a test gives by this name.
pub fn limit(name: &str, usual: Duration) -> Duration {
    #[cfg(feature = "stand-ins")]
    let usual = crate::setup::stand_ins::limit(name).unwrap_or(usual);
    #[cfg(not(feature = "stand-ins"))]
    let _ = name;
    usual
}

fn sentences(all: &[&str]) -> String {
    let all: Vec<_> = all.iter().copied().filter(|it| !it.is_empty()).collect();
    all.join(" ")
}

/// The version that a check found, to follow a word; nothing when it found none.
fn in_brackets(result: &Value) -> String {
    let version = result["foundVersion"].as_str();
    version.map_or_else(String::new, |it| format!("({it})"))
}

/// A program that keeps the PATH it started with is told about, never stopped (SPEC 3.3, Paseo). Not
/// knowing says nothing: the item is installed either way.
fn restart_note<'a>(context: &Context<'a>) -> &'a str {
    let watch = &context.item["install"]["noteIfRunning"];
    if watch.is_null() || context.cancel.is_cancelled() {
        return "";
    }
    match context.is_running(text(&watch["image"])) {
        Ok(Some(true)) => text(&watch["message"]),
        _ => "",
    }
}

/// Puts the program's folder on PATH where that is needed (SPEC 3.5, 3.12). One that could not be put
/// there is written down; the program is installed all the same. After a cancel no new write starts:
/// the next run gets here again by "이미 설치됨".
fn fix_path(context: &Context) {
    if context.cancel.is_cancelled() {
        return;
    }
    let fixed = match context.pass.windows {
        true => windows::ensure_on_path(context),
        false => mac::ensure_on_path(context),
    };
    if fixed.is_err_and(|why| !matches!(why.reason, "CANCELLED" | "TIMEOUT")) {
        log::line(&format!("{}: PATH 추가 실패", context.id()));
    }
}
