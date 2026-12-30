//! What a test hands to the engine in place of windows and of the real Paseo (ADR-052). Only
//! `npm run test:rust` builds this, with the cargo feature `stand-ins`; what there is, is described
//! in `tests/helpers/engine/node-engine.mjs`. What only one part needs is in a `stand_ins.rs` of its
//! own, which reads `given` too.

use std::{
    collections::BTreeMap,
    env,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Child, Command},
};

use serde_json::{json, Value};

use crate::{
    programs::{PaseoCli, PASEO_AS_NODE},
    running::hidden,
};

pub fn given() -> Value {
    let given = env::var("ACCOUNTSWITCH_TEST_STAND_INS").unwrap_or_default();
    serde_json::from_str(&given).unwrap_or_default()
}

/// A script that Node runs as Paseo's command line.
pub fn paseo() -> Option<PaseoCli> {
    let given = given();
    let script = given["programs"]["paseo"].as_str()?;
    Some(PaseoCli {
        program: given["node"].as_str()?.into(),
        before: vec![script.into()],
        environment: PASEO_AS_NODE,
    })
}

/// A script that Node runs in place of a program that belongs to the system.
pub fn of_system(program: &Path) -> Option<Command> {
    let given = given();
    let script = given["programs"][program.file_stem()?.to_str()?].as_str()?;
    let mut command = hidden(given["node"].as_str()?);
    command.arg(script);
    Some(command)
}

/// The port to ask the system for: in place of any free one, the one that the test has it give next.
pub fn port(port: u16, given_so_far: usize) -> u16 {
    let next = given()["ports"][given_so_far].as_u64();
    match next {
        Some(next) if port == 0 => next as u16,
        _ => port,
    }
}

/// The file that says that the permissions of the data folder are done, for a test that looks at
/// them; without it they are left alone.
pub fn permissions_done() -> Option<PathBuf> {
    Some(given()["permissions"].as_str()?.into())
}

/// Where a question for a service goes. One that the test names no address for is refused and written
/// down, as `no-network.mjs` does for today's engine.
pub fn address(url: &str) -> io::Result<String> {
    let host = url.split('/').nth(2).unwrap_or_default();
    let given = given();
    if let Some(address) = given["addresses"][format!("https://{host}")].as_str() {
        return Ok(url.replacen(&format!("https://{host}"), address, 1));
    }
    eprintln!("No network in a test: {host}");
    Err(io::Error::other("No network in a test"))
}

/// How far the clock is ahead, in milliseconds: what the file `clock` says, which a test changes
/// while the engine runs.
pub fn clock() -> i64 {
    let ahead = given()["clock"].as_str().map(fs::read_to_string);
    let ahead = ahead.and_then(|it| it.ok()?.trim().parse().ok());
    ahead.unwrap_or(0)
}

/// Whether the test holds this file, as another program does on Windows: it cannot be replaced.
pub fn held(file: &Path) -> bool {
    let given = given();
    let Some(held) = given["held"].as_str() else {
        return false;
    };
    let named = fs::read_to_string(held).and_then(fs::canonicalize).ok();
    let is_held = named.is_some() && fs::canonicalize(file).ok() == named;
    if is_held {
        let tried = File::options()
            .create(true)
            .append(true)
            .open(format!("{held}-tried"));
        tried
            .and_then(|mut tried| writeln!(tried))
            .expect("the test's folder can be written to");
    }
    is_held
}

/// Writes down what would open a window, and starts something that ends as the test says.
pub fn open_window(command: &mut Command) -> io::Result<Child> {
    let given = given();
    let text = |value: &std::ffi::OsStr| value.to_string_lossy().into_owned();
    let folder = command.get_current_dir().map(|it| text(it.as_os_str()));
    let arguments: Vec<_> = command.get_args().map(text).collect();
    let environment: BTreeMap<_, _> = command
        .get_envs()
        .filter_map(|(name, value)| Some((text(name), text(value?))))
        .collect();
    let line = json!({
        "command": text(command.get_program()),
        "args": arguments,
        "options": { "cwd": folder, "env": environment },
    });
    let opened = given["opened"].as_str();
    let opened = opened.ok_or_else(|| io::Error::other("no window was expected"))?;
    let mut opened = File::options().create(true).append(true).open(opened)?;
    writeln!(opened, "{line}")?;

    let ends = &given["terminals"][folder.unwrap_or_default()];
    if ends.is_string() {
        return Err(io::Error::other("as the test says"));
    }
    if let Some(output) = ends["output"].as_str() {
        let output = File::create(output)?;
        command.stdout(output.try_clone()?).stderr(output);
        return command.spawn();
    }
    let code = ends.as_i64().unwrap_or(0).to_string();
    hidden("cmd.exe").args(["/D", "/C", "exit", &code]).spawn()
}

/// The command line of the terminal of this folder: the engine's own, or when the terminal is to run
/// without a window, the same with the terminal in the console of the hidden cmd.
pub fn command_line(line: &str, folder: &str) -> String {
    if given()["terminals"][folder]["output"].is_null() {
        return line.to_owned();
    }
    let quiet = line.replace("\"start \"", "\"start /B \"");
    assert_ne!(quiet, line, "this would open a window");
    quiet
}
