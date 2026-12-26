//! The programs an engine starts: at its own start, and in a setup check. The check runs the list the
//! measuring script took from the Node engine's own check on this computer (`commands.json`), so both
//! start the same programs with the same output. Then it goes through the setup content, as the
//! check of the AI work settings does.

use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use regex_lite::Regex;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    app::CONTENT,
    clock,
    data::{self, Checked, Report},
};

pub const PLATFORM: &str = if cfg!(windows) { "win32" } else { "darwin" };
/// As many programs at once as the engine allows.
const AT_ONCE: usize = 6;
const MOST_OUTPUT: u64 = 256 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    program: String,
    args: Vec<String>,
    timeout_ms: u64,
    /// Given to it besides: Paseo's program runs without a window only with it.
    env: BTreeMap<String, String>,
}

pub fn run(folder: &Path, catalog: &Value) -> Report {
    let started_at = clock::iso(0);
    let runs: Vec<Run> = data::read(&folder.join("commands.json"));
    // The first reads the registry, and the others wait for it.
    let (first, others) = runs.split_at(runs.len().min(1));
    let outputs = Mutex::new(first.iter().map(output).collect::<Vec<_>>());
    let queue = Mutex::new(others.iter());
    thread::scope(|scope| {
        for _ in 0..AT_ONCE {
            let work = || loop {
                let Some(next) = queue.lock().unwrap().next() else {
                    break;
                };
                let text = output(next);
                outputs.lock().unwrap().push(text);
            };
            let _ = thread::Builder::new()
                .stack_size(crate::STACK)
                .spawn_scoped(scope, work);
        }
    });
    let version = Regex::new(r"(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][\w.]+)?").expect("a pattern");
    let versions: Vec<String> = outputs
        .into_inner()
        .unwrap()
        .iter()
        .filter_map(|text| version.find(text).map(|found| found.as_str().to_owned()))
        .collect();
    let same = content_there(folder);
    let items = catalog["items"].as_array().map_or(&[][..], Vec::as_slice);
    let results = items
        .iter()
        .enumerate()
        .map(|(at, item)| Checked {
            id: item["id"].as_str().unwrap_or("").to_owned(),
            status: if at < versions.len() { "ok" } else { "missing" },
            found_version: versions.get(at).cloned(),
            pinned_version: item["pinnedVersion"].as_str().map(str::to_owned),
            message: (!same).then_some("만들어 낸 결과입니다."),
        })
        .collect();
    Report {
        platform: PLATFORM,
        supported: true,
        started_at,
        finished_at: clock::iso(0),
        path_source: "registry",
        results,
    }
}

/// The first program of the check alone, on Windows, where it reads the PATH from the registry.
pub fn path(folder: &Path) {
    let runs: Vec<Run> = data::read(&folder.join("commands.json"));
    if let Some(first) = runs.first().filter(|_| cfg!(windows)) {
        output(first);
    }
}

/// Compares every file of the setup content with the one on the disk, by its hash.
fn content_there(folder: &Path) -> bool {
    CONTENT.iter().fold(true, |same, (name, bytes)| {
        let wanted = Sha256::digest(bytes);
        let there = fs::read(folder.join("content").join(name)).map(Sha256::digest);
        same & there.is_ok_and(|found| found == wanted)
    })
}

/// What `keepToUser` (src/server/folder-access.ts) starts when a folder is already as it should be.
pub fn permissions(folder: &Path) {
    if !cfg!(windows) {
        return;
    }
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let system = |name: &str| format!(r"{system}\System32\{name}");
    let icacls = |of: &Path, more: &[&str], list: &str| {
        let list = folder.join(list);
        let mut args = vec![of.display().to_string()];
        args.extend(more.iter().map(|one| one.to_string()));
        args.extend(["/save".into(), list.display().to_string(), "/C".into(), "/Q".into()]);
        output(&Run { program: system("icacls.exe"), args, timeout_ms: 10_000, env: BTreeMap::new() });
        let _ = fs::read(&list);
        let _ = fs::remove_file(&list);
    };
    thread::scope(|scope| {
        scope.spawn(|| icacls(folder, &[], "a.tmp"));
        scope.spawn(|| icacls(&folder.join("profiles"), &["/T"], "b.tmp"));
        let args = ["/user", "/fo", "csv", "/nh"].map(str::to_owned).to_vec();
        output(&Run { program: system("whoami.exe"), args, timeout_ms: 10_000, env: BTreeMap::new() });
    });
}

/// What a program prints on both outputs, without a window, and nothing when it takes too long.
fn output(run: &Run) -> String {
    let Ok(mut child) = command(run).envs(&run.env).spawn() else {
        return String::new();
    };
    let (out, errors) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    thread::scope(|scope| {
        let out = scope.spawn(|| read(out));
        let errors = scope.spawn(|| read(errors));
        wait(&mut child, Duration::from_millis(run.timeout_ms));
        out.join().unwrap_or_default() + &errors.join().unwrap_or_default()
    })
}

fn read(from: impl Read) -> String {
    let mut bytes = Vec::new();
    let _ = from.take(MOST_OUTPUT).read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

fn wait(child: &mut Child, most: Duration) {
    let end = Instant::now() + most;
    while matches!(child.try_wait(), Ok(None)) {
        if Instant::now() > end {
            let _ = child.kill();
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(windows)]
fn command(run: &Run) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let lower = run.program.to_ascii_lowercase();
    let mut command = if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        let mut shell = Command::new("cmd.exe");
        shell.raw_arg(format!(r#"/d /s /c ""{}" {}""#, run.program, run.args.join(" ")));
        shell
    } else {
        let mut own = Command::new(&run.program);
        own.args(&run.args);
        own
    };
    command.creation_flags(CREATE_NO_WINDOW);
    piped(command)
}

#[cfg(not(windows))]
fn command(run: &Run) -> Command {
    let mut own = Command::new(&run.program);
    own.args(&run.args);
    piped(own)
}

fn piped(mut command: Command) -> Command {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}
