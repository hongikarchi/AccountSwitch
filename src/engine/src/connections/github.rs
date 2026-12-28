//! GitHub, signed in by gh (SPEC 8.6). gh asks GitHub for the token and keeps it. Of what it prints,
//! only the one-time code is taken, and of its state the account and whether it still counts.

use std::time::Duration;

use serde_json::{Map, Value};

use super::{
    find::{mac_folders, program, program_files, Launch},
    service::{Codes, Service, State, Status},
    text::{contains, is_github_login, length},
};
use crate::{json, programs::local_app_data};

const HOST: &str = "github.com";
const FAILED: &str = "GITHUB_STATUS_FAILED";
const TOO_OLD: &str = "GH_TOO_OLD";

pub const GITHUB: Service = Service {
    codes: Codes {
        unavailable: "GH_UNAVAILABLE",
        busy: "GITHUB_BUSY",
        not_connected: "GITHUB_NOT_CONNECTED",
        login_failed: "GITHUB_LOGIN_FAILED",
        login_timeout: "GITHUB_LOGIN_TIMEOUT",
        logout_failed: "GITHUB_LOGOUT_FAILED",
        status_failed: FAILED,
    },
    find,
    // With one of these gh uses a token of the environment in place of its own login.
    without: &[
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "GH_ENTERPRISE_TOKEN",
        "GITHUB_ENTERPRISE_TOKEN",
        "GH_HOST",
    ],
    with: &[
        ("GH_PROMPT_DISABLED", "1"),
        ("GH_NO_UPDATE_NOTIFIER", "1"),
        ("GH_SPINNER_DISABLED", "1"),
        ("NO_COLOR", "1"),
    ],
    in_temporary_folder: false,
    state: &["auth", "status", "--json", "hosts", "--hostname", HOST],
    state_limit: Duration::from_secs(10),
    read_state,
    login: &[
        "auth",
        "login",
        "--web",
        "--hostname",
        HOST,
        "--git-protocol",
        "https",
        "--skip-ssh-key",
        "--clipboard",
    ],
    // The one-time code ends after 15 minutes.
    login_limit: Duration::from_secs(15 * 60),
    shows_limit: true,
    read_login,
    login_failure: |seen| is_too_old(seen).then_some(TOO_OLD),
    judged_by_state: false,
    saved: &[],
    // Without a terminal gh leaves this out. It can be done again and again.
    after_login: Some(&["auth", "setup-git", "--hostname", HOST]),
    git_account: Some(&["api", "user", "--hostname", HOST, "--jq", "{id,login,name}"]),
    logout: &["auth", "logout", "--hostname", HOST, "--user"],
    logout_names_login: true,
};

fn find() -> Option<Launch> {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::program("gh") {
        return given;
    }
    let found = if cfg!(windows) {
        let folders = [
            program_files().join("GitHub CLI"),
            local_app_data().join("Programs").join("GitHub CLI"),
        ];
        program("gh", &folders)
    } else {
        program("gh", &mac_folders(".local/bin"))
    };
    found.map(Launch::from)
}

/// What a gh says that does not know an option of the commands above.
fn is_too_old(text: &str) -> bool {
    contains(text, &["unknown flag"])
}

/// Of the accounts that gh knows on github.com, the one in use.
pub fn read_state(code: Option<i32>, output: &str, errors: &str) -> Status {
    if is_too_old(errors) {
        return Status::unknown(TOO_OLD);
    }
    // gh ends with 0 whatever the state of the login is.
    let Some(accounts) = accounts(output).filter(|_| code == Some(0)) else {
        return Status::unknown(FAILED);
    };
    let Some((state, _, login)) = accounts.iter().find(|(_, active, _)| *active) else {
        return Status::of(State::Disconnected);
    };
    if !is_github_login(login) {
        return Status::unknown(FAILED);
    }
    let status = match state.as_str() {
        "success" => Status::of(State::Connected),
        "error" => Status::of(State::Expired),
        _ => Status::unknown(FAILED),
    };
    Status {
        login: Some(login.clone()),
        ..status
    }
}

/// The state, whether it is in use, and the name of each account on github.com. Nothing when one of
/// any host is not in the form that is known.
fn accounts(output: &str) -> Option<Vec<(String, bool, String)>> {
    let said = json::parse(output.as_bytes()).ok()?;
    let mut on_github = Vec::new();
    for (host, accounts) in said.get("hosts")?.as_object()? {
        for account in accounts.as_array()? {
            let text = |field| account.get(field)?.as_str().map(str::to_owned);
            let active = account.get("active")?.as_bool()?;
            let login = text("login").filter(|it| length(it) <= 100)?;
            let account = (text("state")?, active, login);
            if host == HOST {
                on_github.push(account);
            }
        }
    }
    Some(on_github)
}

/// The one-time code, and whether gh says that it copied it.
fn read_login(seen: &str, job: &mut Map<String, Value>) {
    if job.contains_key("code") {
        return;
    }
    let mut lines = seen.lines().filter(|line| contains(line, &["code"]));
    if let Some((line, code)) = lines.find_map(|line| Some((line, one_time_code(line)?))) {
        job.insert("code".into(), code.into());
        let copied = contains(line, &["copied to clipboard"]);
        job.insert("copied".into(), copied.into());
    }
}

/// The first `AB12-CD34` that stands alone.
fn one_time_code(line: &str) -> Option<&str> {
    const LENGTH: usize = 9;
    let bytes = line.as_bytes();
    let in_word = |at: usize| {
        let byte = bytes.get(at);
        byte.is_some_and(|it| it.is_ascii_alphanumeric() || *it == b'_')
    };
    let is_code = |code: &[u8]| {
        let fits = |(at, it): (usize, &u8)| match at {
            4 => *it == b'-',
            _ => it.is_ascii_digit() || it.is_ascii_uppercase(),
        };
        code.iter().enumerate().all(fits)
    };
    let mut windows = bytes.windows(LENGTH).enumerate();
    let (at, _) = windows.find(|(at, code)| {
        let begins = *at == 0 || !in_word(at - 1);
        begins && is_code(code) && !in_word(at + LENGTH)
    })?;
    line.get(at..at + LENGTH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_code_is_taken_once_and_only_where_it_stands_alone() {
        let read = |seen: &str| {
            let mut job = Map::new();
            read_login(seen, &mut job);
            Value::Object(job).to_string()
        };
        let copied = "\n! One-time code (AB12-CD34) copied to clipboard\r\nOpen this URL";
        assert_eq!(read(copied), r#"{"code":"AB12-CD34","copied":true}"#);
        assert_eq!(
            read("AB12-CD34\nfirst copy your one-time CODE: EF56-GH78"),
            r#"{"code":"EF56-GH78","copied":false}"#
        );
        for none in [
            "one-time code: XAB12-CD34",
            "one-time code: AB12-CD345",
            "one-time code: _AB12-CD34",
            "one-time code: ab12-cd34",
            "one-time code: AB12-CD3",
            "AB12-CD34",
            "",
        ] {
            assert_eq!(read(none), "{}", "{none}");
        }
        // One that is known stays.
        let mut job = Map::new();
        read_login("code AB12-CD34", &mut job);
        read_login("code EF56-GH78", &mut job);
        assert_eq!(job["code"], "AB12-CD34");
    }
}
