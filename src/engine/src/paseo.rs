//! "Paseo 열기" (SPEC 4.1, ADR-012): the folder's Paseo workspace, registered if needed, and the
//! Paseo window brought to it. No agent is made and no message is sent.

use std::{thread, time::Duration, time::Instant};

use serde_json::{json, Value};

use crate::{
    launcher::{full_path, open_window, usable_folder},
    programs::{self, PaseoCli},
    running::{detached, environment_without, hidden, output_of},
};

const CLI_LIMIT: Duration = Duration::from_secs(30);
const DAEMON_LIMIT: Duration = Duration::from_secs(20);

/// The marks of a Paseo agent that this engine may have been started from: with them the CLI would
/// act in that agent's workspace, whatever the path says.
const AGENT_MARKS: [&str; 5] = [
    "PASEO_AGENT_ID",
    "PASEO_AGENT_CWD",
    "PASEO_WORKSPACE_ID",
    "PASEO_CLI",
    "PASEO_DESKTOP_CLI",
];
/// With these the program would run as Node and open no window.
const NODE_MARKS: [&str; 3] = [
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_NO_ATTACH_CONSOLE",
    "PASEO_NODE_ENV",
];

/// Registers the folder in Paseo and brings the window to it. From outside, Paseo takes only the
/// link of an agent; without one the answer is `window`, and the page has the shell bring Paseo
/// forward.
pub fn open(folder: &str) -> Result<Value, &'static str> {
    let folder = usable_folder(folder)?;
    let cli = programs::paseo().ok_or("PASEO_UNAVAILABLE")?;
    let server = server_id(&cli).ok_or("PASEO_FAILED")?;
    let workspace = workspace(&cli, &folder).ok_or("PASEO_FAILED")?;
    let agents = ask(&cli, &["ls", "--global", "--json"]);
    let agent = entries(&agents)
        .find(|it| it["workspaceId"] == *workspace && it["background"] != true)
        .and_then(|it| text(it, "id"));
    if let Some(agent) = &agent {
        let link = format!("paseo://h/{}/agent/{}", encoded(&server), encoded(agent));
        start_desktop(&cli, &[&link]);
    }
    let shown = if agent.is_some() { "agent" } else { "window" };
    Ok(json!({ "folder": folder, "workspaceId": workspace, "shown": shown }))
}

/// The daemon's id. When it does not answer, the desktop app is started and has a while to do so.
fn server_id(cli: &PaseoCli) -> Option<String> {
    let id = || text(&ask(cli, &["status", "--json"]), "serverId");
    if let Some(id) = id() {
        return Some(id);
    }
    start_desktop(cli, &[]);
    let until = Instant::now() + DAEMON_LIMIT;
    while Instant::now() < until {
        thread::sleep(Duration::from_secs(1));
        if let Some(id) = id() {
            return Some(id);
        }
    }
    None
}

/// The visible local workspace of the folder, made (with its project) when there is none.
fn workspace(cli: &PaseoCli, folder: &str) -> Option<String> {
    let same = |cwd: &Value| {
        let cwd = cwd.as_str().and_then(full_path);
        cwd.is_some_and(|cwd| cwd.to_lowercase() == folder.to_lowercase())
    };
    let list = ask(cli, &["workspace", "ls", "--json"]);
    let found = entries(&list)
        .find(|it| it["isolation"] == "local" && it["background"] != true && same(&it["cwd"]))
        .and_then(|it| text(it, "workspaceId"));
    found.or_else(|| {
        let create = ["workspace", "create", "--isolation", "local", "--path"];
        let made = ask(
            cli,
            &[&create[..], &[folder, "--no-background", "--json"]].concat(),
        );
        text(&made, "workspaceId")
    })
}

/// What a command of Paseo's answers.
fn ask(cli: &PaseoCli, arguments: &[&str]) -> Value {
    let mut command = hidden(&cli.program);
    command
        .args(&cli.before)
        .args(arguments)
        .env_clear()
        .envs(environment_without(&AGENT_MARKS))
        .envs(cli.environment.iter().copied());
    json_in(&output_of(&mut command, CLI_LIMIT))
}

/// The JSON in an output, from the first line that starts with `{` or `[`: a line before it, such as
/// "Created workspace <id> - <folder name>", may hold brackets of a folder's name.
fn json_in(output: &str) -> Value {
    let output = format!("\n{output}");
    ["\n{", "\n["]
        .iter()
        .filter_map(|start| output.find(start))
        .min()
        .and_then(|start| serde_json::from_str(&output[start..]).ok())
        .unwrap_or_default()
}

fn entries(list: &Value) -> impl Iterator<Item = &Value> {
    list.as_array().into_iter().flatten()
}

fn text(answer: &Value, name: &str) -> Option<String> {
    let text = answer[name].as_str().filter(|text| !text.is_empty());
    text.map(str::to_owned)
}

/// Starts the app, or hands a link to the one that runs.
fn start_desktop(cli: &PaseoCli, arguments: &[&str]) {
    let mut command = detached(&cli.program);
    command
        .args(arguments)
        .env_clear()
        .envs(environment_without(
            &[&AGENT_MARKS[..], &NODE_MARKS].concat(),
        ));
    // When it does not start, the daemon does not answer either, and that is what the page hears.
    let _ = open_window(&mut command);
}

/// As `encodeURIComponent`.
fn encoded(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            it if it.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&it) => {
                char::from(it).to_string()
            }
            it => format!("%{it:02X}"),
        })
        .collect()
}
