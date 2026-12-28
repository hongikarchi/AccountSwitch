//! Vercel, signed in by its own program (SPEC 8.7), which opens the browser and keeps the login. Of
//! what it prints, only the user's name and the code of the sign-in are taken.

use std::time::Duration;

use serde_json::{Map, Value};

use super::{
    find::{npm_program, Launch},
    service::{Codes, Service, State, Status},
    text::{contains, trimmed},
};
use crate::json;

const FAILED: &str = "VERCEL_STATUS_FAILED";

pub const VERCEL: Service = Service {
    codes: Codes {
        unavailable: "VERCEL_UNAVAILABLE",
        busy: "VERCEL_BUSY",
        not_connected: "VERCEL_NOT_CONNECTED",
        login_failed: "VERCEL_LOGIN_FAILED",
        login_timeout: "VERCEL_LOGIN_TIMEOUT",
        logout_failed: "VERCEL_LOGOUT_FAILED",
        status_failed: FAILED,
    },
    find,
    // With a token of the environment vercel does not use its own login; `CI` keeps it from the
    // browser.
    without: &[
        "VERCEL_TOKEN",
        "VERCEL_AUTH_TOKEN",
        "VERCEL_OIDC_TOKEN",
        "VERCEL_OIDC_TOKEN_FILE",
        "CI",
    ],
    with: &[
        ("NO_COLOR", "1"),
        ("FORCE_COLOR", "0"),
        ("VERCEL_TELEMETRY_DISABLED", "1"),
    ],
    // A linked project in the folder would change whose account vercel looks at.
    in_temporary_folder: true,
    state: &["whoami"],
    state_limit: Duration::from_secs(20),
    read_state,
    login: &["login"],
    // Vercel says how long the code counts, and vercel does not print it.
    login_limit: Duration::from_secs(15 * 60),
    shows_limit: false,
    read_login,
    login_failure: |_| None,
    // It may still ask something after it saved the login, which nobody can answer here.
    judged_by_state: true,
    saved: &["congratulations", "logged in", "signed in"],
    after_login: None,
    git_account: None,
    logout: &["logout"],
    logout_names_login: false,
};

fn find() -> Option<Launch> {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::program("vercel") {
        return given;
    }
    npm_program("vercel", "dist/vc.js")
}

/// What `vercel whoami` says without a terminal: only the user's name.
pub fn read_state(code: Option<i32>, output: &str, errors: &str) -> Status {
    let text = trimmed(output);
    // Started by an AI agent, vercel answers in JSON.
    let said = json::parse(text.as_bytes()).ok();
    let named = match said.as_ref().and_then(|it| it.get("username")) {
        Some(Value::String(name)) => name.clone(),
        Some(other) => other.to_string(),
        None => text.to_owned(),
    };
    if code == Some(0) {
        if is_user(&named) {
            return Status {
                login: Some(named),
                ..Status::of(State::Connected)
            };
        }
        return Status::unknown(FAILED);
    }
    let says = |words| contains(output, words) || contains(errors, words);
    if says(&["login_required", "not valid or has expired"]) {
        Status::of(State::Expired)
    } else if code.is_some() && says(&["logged out"]) {
        Status::of(State::Disconnected)
    } else {
        Status::unknown(FAILED)
    }
}

fn is_user(text: &str) -> bool {
    let plain = |it: u8| it.is_ascii_alphanumeric() || b"_.-".contains(&it);
    text.len() <= 100
        && text.starts_with(|it: char| it.is_ascii_alphanumeric())
        && text.bytes().all(plain)
}

fn read_login(seen: &str, job: &mut Map<String, Value>) {
    if job.contains_key("url") {
        return;
    }
    if let Some(code) = login_code(seen) {
        job.insert("code".into(), code.into());
        job.insert("url".into(), format!("{PAGE}{code}").into());
    }
}

const PAGE: &str = "https://vercel.com/oauth/device?user_code=";

/// The code in the address of Vercel's own page. The address is made again from the code alone.
pub fn login_code(seen: &str) -> Option<&str> {
    let mut found = seen.match_indices(PAGE).map(|(at, _)| {
        let rest = &seen[at + PAGE.len()..];
        let other = |it: char| !(it.is_ascii_alphanumeric() || it == '-');
        let end = rest.find(other).unwrap_or(rest.len());
        &rest[..end.min(21)]
    });
    let code = found.find(|it| it.len() >= 4)?;
    let part = |it: &str| {
        let plain = |it: u8| it.is_ascii_digit() || it.is_ascii_uppercase();
        (4..=10).contains(&it.len()) && it.bytes().all(plain)
    };
    let fits = match code.split_once('-') {
        Some((first, second)) => part(first) && part(second),
        None => part(code),
    };
    fits.then_some(code)
}
