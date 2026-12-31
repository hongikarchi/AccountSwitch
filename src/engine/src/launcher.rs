//! "터미널 열기" (SPEC 4): a terminal with Claude Code or Codex CLI in a folder. The desktop window
//! only picks the folder (ADR-037).

use std::{
    ffi::OsStr,
    fs, io,
    path::Path,
    process::{Child, Command},
    time::Duration,
};

use serde_json::{json, Value};

use crate::{
    programs::{self, Provider},
    running::{environment_without, hidden, wait},
};

/// `start` returns once the terminal has its window, and the hidden cmd ends with it.
const LIMIT: Duration = Duration::from_secs(10);

/// The whole command line, one fixed text: the folder and the program travel outside it, so nothing
/// a folder is called can reach cmd's parser as a command.
///
/// The hidden outer cmd expands the title and ComSpec itself, inside quotes, where a value is not parsed
/// again. `%^NAME%` is a variable no one has, so the outer cmd leaves it and only drops the caret; the
/// inner cmd then gets `%NAME%` and expands the program path inside its own quotes. Each `^"` is a
/// literal quote for the inner command line and does not end a quoted part of the outer one. /S makes the
/// inner cmd strip exactly the outermost pair, whatever the path holds.
const COMMAND_LINE: &str = r#"/D /S /V:OFF /C "start "%ACCOUNTSWITCH_LAUNCH_TITLE%" "%ComSpec%" /D /S /V:OFF /K ^"^"%^ACCOUNTSWITCH_LAUNCH_PROGRAM%^"^"""#;

/// What the page needs for its buttons.
pub fn status() -> Value {
    let installed = |provider: Provider| provider.program().is_some();
    json!({
        "platform": programs::platform(),
        "installed": {
            Provider::Claude.id(): installed(Provider::Claude),
            Provider::Codex.id(): installed(Provider::Codex),
        },
        "paseo": programs::paseo().is_some(),
    })
}

/// Opens the terminal; a refusal is the code that the page knows.
pub fn open(provider: Provider, folder: &str) -> Result<Value, &'static str> {
    let folder = usable_folder(folder)?;
    let program = provider
        .program()
        .filter(|it| !it.as_os_str().as_encoded_bytes().contains(&b'"') && it.exists())
        .ok_or("CLI_UNAVAILABLE")?;
    let mut command = terminal(provider, &folder, &program);
    let mut child = open_window(&mut command).map_err(|_| "LAUNCH_FAILED")?;
    match wait(&mut child, LIMIT) {
        Some(status) if status.success() => Ok(json!({ "folder": folder })),
        Some(_) => Err("LAUNCH_FAILED"),
        None => {
            // Only the hidden cmd: a terminal that did open is the user's.
            let _ = child.kill();
            Err("LAUNCH_FAILED")
        }
    }
}

/// Starts what the user will see. A test never does: its build writes it down instead.
pub fn open_window(command: &mut Command) -> io::Result<Child> {
    #[cfg(feature = "stand-ins")]
    return crate::stand_ins::open_window(command);
    #[cfg(not(feature = "stand-ins"))]
    command.spawn()
}

/// The folder as Windows writes it, or why nothing can be opened in it.
pub fn usable_folder(folder: &str) -> Result<String, &'static str> {
    if !cfg!(windows) {
        return Err("UNSUPPORTED_PLATFORM");
    }
    if folder.contains(|it: char| it < ' ') {
        return Err("FOLDER_INVALID");
    }
    // cmd cannot start in a UNC path: it would silently run in the Windows folder instead.
    if folder.replace('/', "\\").starts_with("\\\\") {
        return Err("FOLDER_NETWORK");
    }
    let folder = full_path(folder)
        .filter(|_| !folder[2..].contains(['<', '>', ':', '"', '|', '?', '*']))
        .ok_or("FOLDER_INVALID")?;
    // With this prefix Windows takes the name as it is and does not drop a dot or space at its end.
    match fs::metadata(format!("\\\\?\\{folder}")) {
        Ok(found) if found.is_dir() => Ok(folder),
        _ => Err("FOLDER_NOT_FOUND"),
    }
}

/// A path that begins with a drive, with one kind of separator, none at its end and no `.` or `..`.
pub fn full_path(path: &str) -> Option<String> {
    let (drive, rest) = path.split_at_checked(2)?;
    let named = drive.starts_with(|it: char| it.is_ascii_alphabetic()) && drive.ends_with(':');
    if !named || !rest.starts_with(['\\', '/']) {
        return None;
    }
    let mut names = Vec::new();
    for name in rest.split(['\\', '/']) {
        match name {
            "" | "." => {}
            ".." => drop(names.pop()),
            name => names.push(name),
        }
    }
    Some(format!("{drive}\\{}", names.join("\\")))
}

fn terminal(provider: Provider, folder: &str, program: &Path) -> Command {
    // Never found by its name: the chosen folder would be looked in first.
    let cmd = programs::of_windows("cmd.exe");
    // CLAUDECODE would make Claude Code refuse to start, as if inside another session.
    let foreign = [provider.foreign_logins(), &["CLAUDECODE", "COMSPEC"]].concat();
    let line = COMMAND_LINE;
    #[cfg(feature = "stand-ins")]
    let line = crate::stand_ins::command_line(line, folder);
    let mut command = hidden(&cmd);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(&mut command, line);
    #[cfg(not(windows))]
    command.arg(line);
    environment_without(&mut command, &foreign)
        .current_dir(folder)
        .env("ComSpec", cmd)
        .env("ACCOUNTSWITCH_LAUNCH_TITLE", title(provider, folder))
        .env("ACCOUNTSWITCH_LAUNCH_PROGRAM", program);
    match provider {
        // Claude Code would otherwise put its own title on the window.
        Provider::Claude => {
            command.env("CLAUDE_CODE_DISABLE_TERMINAL_TITLE", "1");
        }
        // What npm's wrapper script would set; the program finds its own tools through these.
        Provider::Codex => {
            if let Some(root) = npm_package_of(program) {
                command
                    .env("CODEX_MANAGED_BY_NPM", "1")
                    .env("CODEX_MANAGED_PACKAGE_ROOT", root);
            }
        }
    }
    command
}

/// The name of the folder; a drive has only its path.
fn title(provider: Provider, folder: &str) -> String {
    let program = match provider {
        Provider::Claude => "Claude Code",
        Provider::Codex => "Codex",
    };
    let name = match folder.rsplit_once('\\') {
        Some((_, name)) if !name.is_empty() => name,
        _ => folder,
    };
    format!("{program} - {name}")
}

/// The npm package that a codex.exe lies in, or `None` when it came some other way.
fn npm_package_of(program: &Path) -> Option<&OsStr> {
    const PACKAGE: &str = "\\node_modules\\@openai\\codex";
    let program = program.to_str()?;
    let same_length = program.to_ascii_lowercase().replace('/', "\\");
    let start = same_length.rfind(&format!("{PACKAGE}\\node_modules\\"))?;
    Some(OsStr::new(&program[..start + PACKAGE.len()]))
}
