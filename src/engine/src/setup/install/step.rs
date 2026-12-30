//! What the steps of an install share: what they work with, how they end, the look at a file before it
//! runs, and whether a program runs. As `install-context.ts`. It starts no step but through `run`, which
//! knows the file of each kind.

use std::{
    io,
    path::PathBuf,
    time::{Duration, Instant},
};

use serde_json::Value;

use super::{
    ai_settings, claude, files, in_use, installer, mac, npm, paseo, python, retired_mcp, rhino,
    script, shared_mcp, window_control, windows, winget,
};
use crate::{
    running::{Cancel, Ended},
    setup::{
        check::{self, pc, text, versions, Pass, Request},
        computer, downloads,
        latest::{self, Latest},
        log,
        stop::{Stop, INSTALL_FAILED},
    },
};

/// The variable by which Claude Code knows that it runs within itself.
pub const SESSION: &str = "CLAUDECODE";
/// Windows PowerShell by its full path, so nothing else called that can answer.
pub const POWERSHELL: &str = "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
pub const REBOOT_NOTE: &str = "PC를 다시 시작해야 설치가 마무리됩니다.";
pub const REBOOT_RETRY: &str = "PC를 다시 시작한 뒤 다시 시도하세요.";
pub const REBOOT_SOON: &str = "PC가 곧 다시 시작될 수 있습니다. 열어 둔 파일을 저장하세요.";

/// What a step has to work with. One for each time that an item is tried.
pub struct Context<'a> {
    /// The item as the catalog of this system has it.
    pub item: &'a Value,
    /// What the check before the steps found.
    pub precheck: &'a Value,
    /// The user said yes to what this clean-up item asks (SPEC 3.3).
    pub replace: bool,
    /// The steps are those of an update (SPEC 3.13).
    pub is_update: bool,
    /// Finds programs and fills in the paths of the catalog, by PATH as it is now.
    pub pass: Pass,
    /// The facts of the TypeScript that only installs need.
    pub facts: Value,
    /// Is set at once by a cancel. What runs then may go on; nothing new begins.
    pub cancel: Cancel,
    /// Is set when the current command took longer than a cancel gives it.
    pub kill: Cancel,
    /// When the time of the item is up.
    pub until: Instant,
}

/// How a step ended that did what it could. One that ends the item, or could not even begin, is a
/// `Stop` instead.
#[derive(Default)]
pub struct Outcome {
    /// A command ran, or files changed: whatever came of it, the item is worth another check.
    pub ran: bool,
    /// What to report when that check does not find the item installed. A next step may still try.
    pub failure: Option<Stop>,
    /// The same, and no next step may try: it would only go around the reason.
    pub stop: Option<Stop>,
    /// Said along when that check does find it installed.
    pub note: Option<String>,
}

impl Outcome {
    pub fn ran() -> Self {
        Self {
            ran: true,
            ..Self::default()
        }
    }
}

/// A command of a step. It gets no API key, no folder of an account, and no session of whoever started
/// the engine (SPEC 3.7).
#[derive(Default)]
pub struct Call<'a> {
    pub program: &'a str,
    pub arguments: Vec<&'a str>,
    /// Where it runs, when that is not where the engine does.
    pub folder: Option<&'a str>,
    /// More variables for it.
    pub environment: &'a [(&'a str, &'a str)],
    /// Goes into the log in place of the command line, for a script.
    pub label: Option<&'a str>,
    /// Only how it ended goes into the log, and not what it printed.
    pub quiet: bool,
    /// Less than what is left of the item's time, for one that the item can do without.
    pub most: Option<Duration>,
}

/// Does one step of the catalog.
pub fn run(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    match text(&step["kind"]) {
        "winget" => winget::install(context, step),
        "download-installer" => installer::install(context, step),
        "download-latest" => installer::install_latest(context, step),
        "npm-global" => npm::install(context, step),
        "manual" => Err(Stop::needs_user("MANUAL", text(&step["message"]))),
        "stop-if-running" => in_use::stop_if_running(context, step).map(|()| Outcome::default()),
        "powershell-script" => script::powershell(context, step),
        "shell-script" => script::shell(context, step),
        "claude-restore" => claude::restore(context),
        "claude-plugin" => claude::plugin(context, step),
        "pip" => python::pip(context, step),
        "uv-python" => python::uv_python(context, step),
        "uv-pip" => python::uv_pip(context, step),
        "uv-self-update" => python::uv_self_update(context, step),
        "environment" => windows::environment(context, step),
        "remove-shared-mcp" => shared_mcp::remove(context),
        "remove-retired-mcp" => retired_mcp::remove(context),
        "window-control" => window_control::install(context),
        "ai-settings" => ai_settings::apply(context),
        "rhino-settings" => rhino::apply(context),
        "paseo-settings" => paseo::apply(context),
        "developer-tools" => mac::developer_tools(context, step),
        "unpack-latest" => mac::unpack_latest(context, step),
        "mac-app" => mac::app(context, step),
        "mac-signed-app" => mac::signed_app(context, step),
        "shell-path" => mac::shell_path(context, step),
        other => Err(Stop::unexpected(format!("no step is called {other}"))),
    }
}

impl Context<'_> {
    pub fn id(&self) -> &str {
        text(&self.item["id"])
    }

    /// What is left of the item's time.
    pub fn left(&self) -> Duration {
        self.until.saturating_duration_since(Instant::now())
    }

    /// Ends the item once it is cancelled, before something new begins.
    pub fn go_on(&self) -> Result<(), Stop> {
        match self.cancel.is_cancelled() {
            true => Err(Stop::cancelled()),
            false => Ok(()),
        }
    }

    /// Runs a command and writes it down. A cancel that it outlasted and the end of its time end the
    /// item. The error within is one that did not start.
    pub fn exec(&self, call: &Call) -> Result<io::Result<Ended>, Stop> {
        let left = self.left();
        let limit = call.most.map_or(left, |most| most.min(left));
        if limit.is_zero() {
            return Err(Stop::timeout());
        }
        match call.label {
            Some(label) => log::line(&format!("$ {label}")),
            None => log::command(call.program, &call.arguments),
        }
        let request = Request {
            program: call.program,
            arguments: call.arguments.clone(),
            limit,
            folder: call.folder,
            environment: call.environment,
        };
        let ended = pc::run_without(&[SESSION], &request, &self.kill);
        let was_ended = ended.as_ref().is_ok_and(|it| it.code.is_none());
        let timed_out = ended.as_ref().is_ok_and(|it| it.timed_out);
        let is_cancelled = was_ended && !timed_out && self.cancel.is_cancelled();
        log::result(&ended, is_cancelled, call.quiet);
        match (is_cancelled, timed_out) {
            (true, _) => Err(Stop::cancelled()),
            (_, true) => Err(Stop::timeout()),
            _ => Ok(ended),
        }
    }

    /// Runs a script of Windows PowerShell and gives what it printed. That is PATH and the like, which
    /// has no place in a log; nothing when it failed.
    pub fn powershell(
        &self,
        script: &str,
        label: &str,
        environment: &[(&str, &str)],
    ) -> Result<Option<String>, Stop> {
        let ended = self.exec(&Call {
            program: &self.pass.path(POWERSHELL),
            arguments: vec!["-NoProfile", "-NonInteractive", "-Command", script],
            environment,
            label: Some(&format!("PowerShell: {label}")),
            quiet: true,
            ..Call::default()
        })?;
        let ended = ended.ok().filter(|it| it.code == Some(0));
        Ok(ended.map(|it| it.output))
    }

    /// A small file of a publisher, into memory.
    pub fn read(&self, url: &str) -> Result<Vec<u8>, Stop> {
        self.pass.read(url, self.left(), &self.cancel)
    }

    /// An installer, onto the disk. Gives where it is. Whoever asked for it cleans it up.
    pub fn download(&self, url: &str) -> Result<String, Stop> {
        let file = downloads_folder().join(downloads::file_name(url)?);
        let file = file.to_string_lossy().into_owned();
        let rules = &self.pass.facts["downloads"];
        files::save(&file, |take| {
            downloads::open(rules, url, self.left(), &self.cancel, take)
        })?;
        Ok(file)
    }

    /// The newest installer of a source, of this major version when there is one.
    pub fn latest(&self, source: &Value, major: Option<&str>) -> Result<Latest, Stop> {
        let installers = &self.pass.facts["installers"];
        let latest = latest::find(installers, source, major, &|url| self.read(url))?;
        let Latest { version, url, .. } = &latest;
        log::line(&format!("{}: 최신 {version} ({url})", self.id()));
        Ok(latest)
    }

    /// Looks again whether the program is in use, just before an installer starts or an app is replaced
    /// (SPEC 3.13): a download takes long.
    pub fn before_installer(&self) -> Result<(), Stop> {
        if self.is_update {
            return in_use::stop_if_in_use(self);
        }
        let mut steps = check::list(&self.item["install"]["steps"]).iter();
        let step = steps.find(|it| it["kind"] == "stop-if-running");
        let step = step.filter(|_| self.item["update"].is_object());
        step.map_or(Ok(()), |step| in_use::stop_if_running(self, step))
    }

    /// The last look at what is about to run, so that nothing can change between this and that.
    pub fn verify(&self, file: &str, sha256: &str) -> Result<(), Stop> {
        let refused = |message: &str| Err(Stop::failed("HASH_MISMATCH", message));
        match files::hash(file) {
            Err(_) => refused("내려받은 설치 파일을 확인하지 못해서 실행하지 않았습니다."),
            Ok(hash) if hash != sha256.to_lowercase() => {
                refused("내려받은 설치 파일이 기대한 파일과 달라서 실행하지 않았습니다.")
            }
            Ok(_) => self.go_on(),
        }
    }

    /// Whether a program runs; `None` when this computer did not say. It only looks: nothing here ever
    /// ends one.
    pub fn is_running(&self, image: &str) -> Result<Option<bool>, Stop> {
        let tasklist = self.pass.path("%SystemRoot%\\System32\\tasklist.exe");
        let filter = format!("IMAGENAME eq {image}");
        let (program, arguments, name) = if self.pass.windows {
            let arguments = vec!["/FI", &filter, "/FO", "CSV", "/NH"];
            (tasklist.as_str(), arguments, "tasklist")
        } else {
            ("/usr/bin/pgrep", vec!["-x", image], "pgrep")
        };
        let ended = self.exec(&Call {
            program,
            arguments,
            label: Some(&format!("{name}: {image}")),
            quiet: true,
            ..Call::default()
        })?;
        let ended = ended.unwrap_or_default();
        Ok(match (self.pass.windows, ended.code) {
            (true, Some(0)) => Some(is_listed(&ended.output, image)),
            (false, Some(code @ (0 | 1))) => Some(code == 0),
            _ => None,
        })
    }

    /// The lock of an account switch (SPEC 3.7), held until what this gives is dropped. Every write to
    /// `~/.claude.json`, also one by `claude` itself, happens meanwhile.
    pub fn claude_lock(&self) -> Result<Box<dyn Send>, Stop> {
        pc::lock_within(self.left(), &self.cancel).ok_or_else(|| {
            let cancelled = self.go_on();
            cancelled.err().unwrap_or_else(Stop::timeout)
        })
    }

    /// Whether what a check found is certainly older than this version.
    pub fn is_newer(&self, version: &str) -> bool {
        versions::is_newer(version, text(&self.precheck["foundVersion"]))
    }
}

/// For the kinds that only Node installs so far (#443).
pub fn not_yet() -> Stop {
    Stop::unexpected("this engine does not install it yet")
}

/// Where downloads go until they have run.
pub fn downloads_folder() -> PathBuf {
    computer::data_folder().join("downloads")
}

/// How an installer ended, and what that says. `declined`: the codes with which it says that the user
/// pressed 아니요, which ends the item (SPEC 3.6).
pub fn judge(ended: io::Result<Ended>, declined: &Value) -> Result<Outcome, Stop> {
    let failure = Some(Stop::failed("INSTALL_FAILED", INSTALL_FAILED));
    let Ok(ended) = ended else {
        return Ok(Outcome {
            failure,
            ..Outcome::default()
        });
    };
    let code = ended.code.map(|code| code as u32);
    if code.is_some_and(|code| check::list(declined).iter().any(|it| *it == code)) {
        let message = "권한 확인에서 '아니요'를 눌렀습니다.";
        return Err(Stop::failed("ELEVATION_DECLINED", message));
    }
    // Any installer of Windows: it is done, and wants a restart or has begun one.
    let (note, message) = match code {
        Some(0) => return Ok(Outcome::ran()),
        Some(3010) => (REBOOT_NOTE, REBOOT_RETRY),
        Some(1641) => (REBOOT_SOON, REBOOT_SOON),
        _ => {
            return Ok(Outcome {
                failure,
                ..Outcome::ran()
            })
        }
    };
    Ok(Outcome {
        note: Some(note.to_owned()),
        stop: Some(Stop::needs_user("REBOOT_PENDING", message)),
        ..Outcome::ran()
    })
}

/// Removes what a step no longer needs. What stays is written down and nothing more: an installer that
/// was just ended can still hold its file, and that must not become the result of the item.
pub fn clean_up(path: &str) {
    if let Err(error) = files::remove(path) {
        let code = log::code_of(&error);
        log::line(&format!("임시 파일 지우기 실패: {path} ({code})"));
    }
}

/// Whether `tasklist /FO CSV /NH` lists exactly this program. What it says when there is none, in any
/// language, does not begin like that.
fn is_listed(output: &str, image: &str) -> bool {
    let start = format!("\"{}\",", image.to_lowercase());
    let mut lines = output.lines().map(|it| it.trim().to_lowercase());
    lines.any(|line| line.starts_with(&start))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_code_says_how_an_installer_ended() {
        let judged = |code: i32| {
            let ended = Ended {
                code: Some(code),
                ..Ended::default()
            };
            let judged = judge(Ok(ended), &json!([1602, 2316632332_u32]));
            judged.map(|it| (it.failure.is_some(), it.stop.map(|it| it.reason)))
        };
        assert_eq!(judged(0).unwrap(), (false, None));
        assert_eq!(judged(1).unwrap(), (true, None));
        assert_eq!(judged(3010).unwrap(), (false, Some("REBOOT_PENDING")));
        assert_eq!(judged(1641).unwrap(), (false, Some("REBOOT_PENDING")));
        // Windows hands on a large code as a negative number.
        for declined in [1602, 2316632332_u32 as i32] {
            assert_eq!(judged(declined).unwrap_err().reason, "ELEVATION_DECLINED");
        }
        let not_started = judge(Err(io::ErrorKind::NotFound.into()), &Value::Null).unwrap();
        assert!(!not_started.ran && not_started.failure.is_some());
    }

    #[test]
    fn only_a_line_of_its_own_says_that_a_program_runs() {
        let listed = "\r\n\"Rhino.exe\",\"4321\",\"Console\",\"1\",\"1,024 K\"\r\n";
        assert!(is_listed(listed, "rhino.exe"));
        assert!(!is_listed(listed, "Rhino"));
        assert!(!is_listed(
            "정보: Rhino.exe 작업이 없습니다.\r\n",
            "Rhino.exe"
        ));
    }
}
