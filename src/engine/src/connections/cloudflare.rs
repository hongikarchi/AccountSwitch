//! Cloudflare, signed in by wrangler (SPEC 8.7), which opens the browser and keeps the login. Of what
//! it prints, only the account's name and the address of the sign-in are taken.

use std::time::Duration;

use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use serde_json::{Map, Value};

use super::{
    find::{npm_program, Launch},
    service::{Codes, Service, State, Status},
    text::{contains, is_space, length, trimmed},
};
use crate::json;

const FAILED: &str = "CLOUDFLARE_STATUS_FAILED";
const TIMEOUT: &str = "CLOUDFLARE_LOGIN_TIMEOUT";

pub const CLOUDFLARE: Service = Service {
    codes: Codes {
        unavailable: "WRANGLER_UNAVAILABLE",
        busy: "CLOUDFLARE_BUSY",
        not_connected: "CLOUDFLARE_NOT_CONNECTED",
        login_failed: "CLOUDFLARE_LOGIN_FAILED",
        login_timeout: TIMEOUT,
        logout_failed: "CLOUDFLARE_LOGOUT_FAILED",
        status_failed: FAILED,
    },
    find,
    // With one of these wrangler uses a key of the environment in place of its own login, sends the
    // sign-in to another server, or refuses it. `CI` makes it take every command as unattended.
    without: &[
        "CLOUDFLARE_API_TOKEN",
        "CF_API_TOKEN",
        "CLOUDFLARE_API_KEY",
        "CF_API_KEY",
        "CLOUDFLARE_EMAIL",
        "CF_EMAIL",
        "WRANGLER_AUTH_DOMAIN",
        "WRANGLER_AUTH_URL",
        "WRANGLER_CLIENT_ID",
        "WRANGLER_TOKEN_URL",
        "WRANGLER_REVOKE_URL",
        "CLOUDFLARE_COMPLIANCE_REGION",
        "CI",
    ],
    with: &[
        ("NO_COLOR", "1"),
        ("FORCE_COLOR", "0"),
        ("WRANGLER_HIDE_BANNER", "true"),
        ("WRANGLER_SEND_METRICS", "false"),
    ],
    // wrangler reads `.env` and its settings from the folder it runs in.
    in_temporary_folder: true,
    // It asks Cloudflare, and may renew the login first.
    state: &["whoami", "--json"],
    state_limit: Duration::from_secs(20),
    read_state,
    login: &["login"],
    // A little longer than wrangler's own two minutes, so that wrangler is the one that ends it.
    login_limit: Duration::from_secs(120 + 15),
    shows_limit: true,
    read_login,
    login_failure: |seen| {
        let says = |words| contains(seen, words);
        if says(&["already in use", "eaddrinuse"]) {
            Some("CLOUDFLARE_PORT_BUSY")
        } else {
            says(&[
                "timed out waiting for authorization",
                "timed out waiting for authorisation",
            ])
            .then_some(TIMEOUT)
        }
    },
    judged_by_state: true,
    saved: &["successfully logged in"],
    after_login: None,
    git_account: None,
    logout: &["logout"],
    logout_names_login: false,
};

fn find() -> Option<Launch> {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::program("wrangler") {
        return given;
    }
    npm_program("wrangler", "bin/wrangler.js")
}

/// What `wrangler whoami --json` says, less all but the state and the name of an account.
pub fn read_state(code: Option<i32>, output: &str, errors: &str) -> Status {
    let said = who_is_there(output);
    match said {
        Some((true, names)) if code == Some(0) => Status {
            login: names.into_iter().find(|it| is_email(it) || is_name(it)),
            ..Status::of(State::Connected)
        },
        Some((false, _)) => Status::of(State::Disconnected),
        // A login that ran out and could not be renewed: wrangler says so, and prints no JSON.
        _ if code.is_some_and(|it| it != 0)
            && contains(errors, &["has expired", "could not be refreshed"]) =>
        {
            Status::of(State::Expired)
        }
        _ => Status::unknown(FAILED),
    }
}

/// Whether someone is signed in, and the names: the e-mail address, then the first account.
fn who_is_there(output: &str) -> Option<(bool, Vec<String>)> {
    let said = json::parse(trimmed(output).as_bytes()).ok()?;
    let signed_in = said.get("loggedIn")?.as_bool()?;
    let mut names = Vec::new();
    if let Some(email) = said.get("email") {
        names.push(email.as_str()?);
    }
    if let Some(accounts) = said.get("accounts") {
        let accounts = accounts.as_array()?.iter();
        let accounts: Option<Vec<_>> = accounts.map(|it| it.get("name")?.as_str()).collect();
        names.extend(accounts?.first());
    }
    Some((signed_in, names.into_iter().map(str::to_owned).collect()))
}

fn is_email(text: &str) -> bool {
    let plain = |part: &str, most| {
        let odd = |it| is_space(it) || "@<>\"".contains(it);
        (1..=most).contains(&length(part)) && !part.contains(odd)
    };
    text.split_once('@')
        .is_some_and(|(name, host)| plain(name, 64) && plain(host, 190))
}

fn is_name(text: &str) -> bool {
    let odd = |it| it <= '\u{1f}' || "<>".contains(it);
    (1..=100).contains(&text.chars().count()) && !text.contains(odd)
}

fn read_login(seen: &str, job: &mut Map<String, Value>) {
    if job.contains_key("url") {
        return;
    }
    if let Some(address) = login_address(seen) {
        job.insert("url".into(), address.into());
    }
}

/// The address of the sign-in, when it is Cloudflare's own page and comes back to wrangler here.
pub fn login_address(seen: &str) -> Option<String> {
    const PAGE: &str = "https://dash.cloudflare.com/oauth2/auth?";
    const MOST: usize = 4000;
    let mut found = seen.match_indices(PAGE).map(|(at, _)| {
        let rest = &seen[at + PAGE.len()..];
        let end = rest.find(is_space).unwrap_or(rest.len());
        let most = rest.char_indices().nth(MOST).map_or(rest.len(), |it| it.0);
        &rest[..end.min(most)]
    });
    let rest = found.find(|it| !it.is_empty())?;
    let (query, mark) = match rest.split_once('#') {
        Some((query, mark)) => (query, Some(mark)),
        None => (rest, None),
    };
    comes_back_here(&in_query(query, "redirect_uri")?).then_some(())?;

    // As `new URL` writes one.
    const MARK: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'<').add(b'>').add(b'`');
    const QUERY: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'<').add(b'>').add(b'\'');
    let mut address = format!("{PAGE}{}", utf8_percent_encode(query, QUERY));
    if let Some(mark) = mark {
        address += &format!("#{}", utf8_percent_encode(mark, MARK));
    }
    Some(address)
}

/// Whether this is the address on this computer where wrangler waits for the browser. Written as
/// wrangler writes it: other ways to say the same are refused.
fn comes_back_here(address: &str) -> bool {
    address
        .strip_prefix("http://localhost:8976")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
}

/// The value of a name in a query, decoded.
fn in_query(query: &str, name: &str) -> Option<String> {
    let decoded = |text: &str| {
        let text = text.replace('+', " ");
        percent_decode_str(&text).decode_utf8_lossy().into_owned()
    };
    query
        .split('&')
        .map(|pair| pair.split_once('=').unwrap_or((pair, "")))
        .find(|(it, _)| decoded(it) == name)
        .map(|(_, value)| decoded(value))
}
