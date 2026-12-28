//! Whether an account is signed in with a subscription, which only its CLI can say.

use std::{path::Path, process::Command, time::Duration};

use serde_json::{json, Value};

use super::javascript::lines;
use crate::{
    json,
    programs::Provider,
    running::{environment_without, hidden, Cancel, Run},
};

const LIMIT: Duration = Duration::from_secs(10);
const MOST_OUTPUT: usize = 64 * 1024;
pub const LOGIN_REQUIRED: &str = "SUBSCRIPTION_LOGIN_REQUIRED";
/// Codex CLI can be told to keep its login elsewhere; that of an account is in its folder.
pub const CODEX_IN_FILE: [&str; 2] = ["-c", "cli_auth_credentials_store=\"file\""];

pub enum Status {
    SignedIn,
    Not(&'static str),
}

impl Status {
    /// As the page gets it.
    pub fn fields(&self) -> Value {
        match self {
            Self::SignedIn => json!({ "available": true, "method": "subscription" }),
            Self::Not(reason) => json!({ "available": false, "reason": reason }),
        }
    }
}

/// The environment for the login in use (`None`) or for the folder of an account: never an API key or
/// another folder that this engine was started with.
pub fn for_account<'a>(
    command: &'a mut Command,
    provider: Provider,
    folder: Option<&Path>,
) -> &'a mut Command {
    environment_without(command, provider.foreign_logins());
    if let Some(folder) = folder {
        command.env(folder_variable(provider), folder);
    }
    command
}

pub fn folder_variable(provider: Provider) -> &'static str {
    match provider {
        Provider::Claude => "CLAUDE_CONFIG_DIR",
        Provider::Codex => "CODEX_HOME",
    }
}

pub fn status(provider: Provider, folder: Option<&Path>) -> Status {
    let Some(program) = provider.program() else {
        return Status::Not("CLI_UNAVAILABLE");
    };
    let mut command = hidden(program);
    match provider {
        Provider::Claude => command.args(["auth", "status", "--json"]),
        Provider::Codex => command.args(["login", "status"]),
    };
    if provider == Provider::Codex && folder.is_some() {
        command.args(CODEX_IN_FILE);
    }
    // Codex CLI says it on standard error; Claude Code's JSON is on standard output only.
    let codex = provider == Provider::Codex;
    let too_much = Cancel::default();
    let mut look = |output: &[u8], errors: &[u8]| {
        if output.len() + if codex { errors.len() } else { 0 } > MOST_OUTPUT {
            too_much.cancel();
        }
    };
    let run = Run {
        cancel: too_much.clone(),
        watch: Some(&mut look),
        ..Run::within(LIMIT)
    };
    let Ok(ended) = run.of(for_account(&mut command, provider, folder)) else {
        return Status::Not("CLI_UNAVAILABLE");
    };
    if too_much.is_cancelled() {
        return Status::Not("AUTH_INVALID");
    }
    if ended.timed_out {
        return Status::Not("AUTH_TIMEOUT");
    }
    let signed_in = match provider {
        Provider::Claude => match says_claude(&ended.output) {
            Some(signed_in) => signed_in,
            None => return Status::Not("AUTH_INVALID"),
        },
        Provider::Codex => says_codex(&ended.output) || says_codex(&ended.errors),
    };
    match ended.code {
        Some(0) if signed_in => Status::SignedIn,
        _ => Status::Not(LOGIN_REQUIRED),
    }
}

/// `None` when it is not what Claude Code answers.
fn says_claude(output: &str) -> Option<bool> {
    let answer = json::parse(output.as_bytes()).ok()?;
    let signed_in = answer.get("loggedIn")?.as_bool()?;
    let method = answer.get("authMethod").map(Value::as_str);
    match method {
        Some(None) => None,
        method => Some(signed_in && method.flatten() == Some("claude.ai")),
    }
}

fn says_codex(output: &str) -> bool {
    lines(output).any(|line| line.trim_end() == "Logged in using ChatGPT")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_subscription_counts() {
        let says = |answer: &str| says_claude(answer);
        assert_eq!(
            says(r#"{"loggedIn":true,"authMethod":"claude.ai"}"#),
            Some(true)
        );
        for no in [
            r#"{"loggedIn":false,"authMethod":"claude.ai"}"#,
            r#"{"loggedIn":true,"authMethod":"apiKey"}"#,
            r#"{"loggedIn":true}"#,
        ] {
            assert_eq!(says(no), Some(false), "{no}");
        }
        for wrong in [
            "",
            "[]",
            "{}",
            r#"{"loggedIn":1}"#,
            r#"{"loggedIn":true,"authMethod":null}"#,
        ] {
            assert_eq!(says(wrong), None, "{wrong}");
        }
        assert!(says_codex("a warning\r\nLogged in using ChatGPT  \n"));
        assert!(!says_codex("Logged in using an API key"));
        assert!(!says_codex("Not Logged in using ChatGPT"));
    }
}
