//! What a test hands to the engine in place of windows and of the real Paseo (ADR-052). Only
//! `npm run test:rust` builds this, with the cargo feature `stand-ins`; what there is, is described
//! in `tests/helpers/engine/node-engine.mjs`.

use std::{
    collections::BTreeMap,
    env,
    fs::File,
    io::{self, Write},
    process::{Child, Command},
};

use serde_json::{json, Value};

use crate::{
    programs::{PaseoCli, PASEO_AS_NODE},
    running::hidden,
};

fn given() -> Value {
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
        return without_window(command, File::create(output)?);
    }
    let code = ends.as_i64().unwrap_or(0).to_string();
    hidden("cmd.exe").args(["/D", "/C", "exit", &code]).spawn()
}

/// The real command line, but its terminal stays in the console of the hidden cmd.
#[cfg(windows)]
fn without_window(command: &Command, output: File) -> io::Result<Child> {
    use std::os::windows::process::CommandExt;

    let line = command.get_args().next().unwrap_or_default();
    let line = line.to_string_lossy();
    let quiet = line.replace("\"start \"", "\"start /B \"");
    assert_ne!(quiet, line, "this would open a window");
    let mut hushed = hidden(command.get_program());
    hushed
        .raw_arg(quiet)
        .current_dir(command.get_current_dir().expect("a terminal has a folder"))
        .env_clear()
        .envs(
            command
                .get_envs()
                .filter_map(|(name, value)| Some((name, value?))),
        )
        .stdout(output.try_clone()?)
        .stderr(output)
        .spawn()
}

#[cfg(not(windows))]
fn without_window(_command: &Command, _output: File) -> io::Result<Child> {
    unreachable!("the launcher is refused before")
}
