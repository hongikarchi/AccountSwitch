//! Renewing an expired login as the CLI itself would, so that an account not in use shows its usage
//! without being used first. Refresh tokens change: a new one is saved at once, and none is sent
//! twice, for the service can then sign the login out.

use std::{fs, path::Path, time::Duration};

use serde_json::{json, Value};

use super::{
    cli_locks::CliLocks,
    login_files::{expires_at, Fields, Part, CLAUDE_LOGIN},
    Accounts, Failed,
};
use crate::{
    https::ask,
    javascript::{is_space, iso, now, number, to_number},
    json, login_lock,
    programs::Provider,
    whole_file::write_whole,
};

const CLAUDE_TOKENS: &str = "https://platform.claude.com/v1/oauth/token";
const CLAUDE_CLIENT: &str = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CODEX_TOKENS: &str = "https://auth.openai.com/oauth/token";
const CODEX_CLIENT: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
/// Inside the time that Claude Code waits for the lock that is held meanwhile (5 tries of 1 to 2 s).
const LIMIT: Duration = Duration::from_secs(8);
/// A login that ends sooner than this counts as ended.
const SOON: f64 = 60_000.0;
/// The service refused the login itself: only signing in again helps.
const LOGIN_EXPIRED: Failed = Failed::Known("LOGIN_EXPIRED");

#[derive(Clone, Copy, PartialEq)]
pub enum Renewed {
    Refreshed,
    /// Nothing had to be done, or it could not be done now.
    Not,
    /// The user has to sign in again.
    Expired,
    Failed,
}

impl Accounts {
    /// Renews the login of an account if it has ended, and saves the new one where the old one was.
    pub fn renew_login(&self, provider: Provider, id: &str) -> Renewed {
        match self.try_to_renew(provider, id) {
            Ok(renewed) => renewed,
            Err(LOGIN_EXPIRED) => Renewed::Expired,
            Err(_) => Renewed::Failed,
        }
    }

    fn try_to_renew(&self, provider: Provider, id: &str) -> Result<Renewed, Failed> {
        let _login = login_lock::hold(provider);
        let folder = {
            let state = self.state();
            if state.is_signing_in(provider) {
                return Ok(Renewed::Not);
            }
            state.profiles.directory(provider, id)?
        };
        let folder = folder.as_deref();
        // A running Codex renews the login in use itself and has no lock to share, and a refresh token
        // used twice signs the login out: that one is left to Codex.
        if folder.is_none() && provider == Provider::Codex {
            return Ok(Renewed::Not);
        }
        let Ok(_at_work) = self.begin() else {
            return Ok(Renewed::Not);
        };
        let locks = CliLocks::take(provider, folder, true, || self.has_ended())?;
        // Read only now: a Claude Code that renewed it meanwhile is not repeated.
        let (part, login) = {
            let state = self.state();
            if state.ended {
                return Ok(Renewed::Not);
            }
            match signed_in(provider, folder)? {
                Some(found) => found,
                None => return Ok(Renewed::Not),
            }
        };
        let now = now();
        if expires_at(&login).is_none_or(|it| it > now as f64 + SOON) {
            return Ok(Renewed::Not);
        }
        // From here on the engine does not end before the answer is saved (`end`).
        let renewed = match provider {
            Provider::Claude => renew_claude(login, now),
            Provider::Codex => renew_codex(login, now),
        }?;
        let state = self.state();
        let saved = save(
            &state.profiles.root,
            provider,
            folder,
            part,
            renewed,
            state.ended,
        );
        // As after a switch.
        drop(locks);
        saved.map(|()| Renewed::Refreshed)
    }
}

/// Where the login is now, and what it is.
fn signed_in(provider: Provider, folder: Option<&Path>) -> Result<Option<(Part, Fields)>, Failed> {
    for part in Part::with_tokens(provider) {
        let mut found = part.read(folder)?;
        if provider == Provider::Claude {
            found = match found.and_then(|mut it| it.shift_remove(CLAUDE_LOGIN)) {
                Some(Value::Object(login)) => Some(login),
                _ => None,
            };
        }
        if let Some(login) = found {
            return Ok(Some((part, login)));
        }
    }
    Ok(None)
}

/// The old refresh token does not work any more: a login that cannot be saved in its place is kept
/// where it can be restored from.
fn save(
    root: &Path,
    provider: Provider,
    folder: Option<&Path>,
    part: Part,
    login: Fields,
    ends: bool,
) -> Result<(), Failed> {
    let login = match provider {
        Provider::Claude => Fields::from_iter([(CLAUDE_LOGIN.to_owned(), login.into())]),
        Provider::Codex => login,
    };
    let rescue = root.join(format!("refresh-rescue-{}-{}.json", provider.id(), now()));
    let keep = || {
        let folder = folder.map_or("default".into(), Path::to_string_lossy);
        let kept = json!({ "folder": folder, "login": login });
        write_whole(&rescue, &json::compact(&kept))
    };
    // An engine that ends may not have the second for which a file is tried that another program holds.
    let kept = ends && keep().is_ok();
    let saved = part.write(folder, Some(&login));
    match &saved {
        Ok(()) if kept => drop(fs::remove_file(&rescue)),
        Err(_) if !kept => keep().map_err(super::at(&rescue))?,
        _ => {}
    }
    saved
}

/// A new `claudeAiOauth` from one that has ended. Its other fields stay.
fn renew_claude(mut login: Fields, now: i64) -> Result<Fields, Failed> {
    let old = refresh_token(login.get("refreshToken"))?;
    let answer = exchange(
        CLAUDE_TOKENS,
        json!({ "grant_type": "refresh_token", "refresh_token": old, "client_id": CLAUDE_CLIENT }),
    )?;
    let text = |name: &str| answer.get(name).filter(|it| it.is_string()).cloned();
    if let Some(token) = text("access_token") {
        login.insert("accessToken".to_owned(), token);
    }
    let seconds = match to_number(answer.get("expires_in")) {
        0.0 => 3600.0,
        seconds => seconds,
    };
    let ends = number(now as f64 + seconds * 1000.0);
    login.insert("expiresAt".to_owned(), ends);
    if let Some(token) = text("refresh_token") {
        login.insert("refreshToken".to_owned(), token);
    }
    if let Some(scopes) = answer.get("scope").and_then(Value::as_str) {
        let scopes: Vec<_> = scopes.split(is_space).filter(|it| !it.is_empty()).collect();
        login.insert("scopes".to_owned(), scopes.into());
    }
    Ok(login)
}

/// A new `auth.json` from one that has ended. The account and everything else stays.
fn renew_codex(mut login: Fields, now: i64) -> Result<Fields, Failed> {
    let tokens = login.get_mut("tokens").and_then(Value::as_object_mut);
    let tokens = tokens.ok_or(LOGIN_EXPIRED)?;
    let old = refresh_token(tokens.get("refresh_token"))?;
    let answer = exchange(
        CODEX_TOKENS,
        json!({ "client_id": CODEX_CLIENT, "grant_type": "refresh_token", "refresh_token": old }),
    )?;
    for name in ["access_token", "id_token", "refresh_token"] {
        if let Some(token) = answer.get(name).filter(|it| it.is_string()) {
            tokens.insert(name.to_owned(), token.clone());
        }
    }
    login.insert("last_refresh".to_owned(), iso(now as f64).into());
    Ok(login)
}

fn refresh_token(token: Option<&Value>) -> Result<Value, Failed> {
    let there = |it: &&Value| it.as_str().is_some_and(|it| !it.is_empty());
    token.filter(there).cloned().ok_or(LOGIN_EXPIRED)
}

/// Sends a refresh token, once. Once the service has answered, the new one is the only one that works:
/// it is kept also from an answer without the other fields.
fn exchange(url: &str, question: Value) -> Result<Value, Failed> {
    let answer = ask(url, &[], Some(&json::compact(&question)), LIMIT);
    let answer = answer.map_err(|error| Failed::Other(error.to_string()))?;
    let told = json::parse(&answer.body).ok().filter(Value::is_object);
    if !(200..300).contains(&answer.status) {
        // RFC 6749: a refusal that names the grant is final; anything else (too many questions, an
        // outage, an answer that cannot be read) is worth another try later.
        let error = told.as_ref().and_then(|it| it.get("error"));
        let error = error.map(|it| it.get("code").filter(|it| !it.is_null()).unwrap_or(it));
        let error = error.and_then(Value::as_str).unwrap_or_default();
        let is_final = [400, 401, 403].contains(&answer.status) && names_the_grant(error);
        return Err(match is_final {
            true => LOGIN_EXPIRED,
            false => Failed::Other(format!("HTTP_{}", answer.status)),
        });
    }
    let has_one = |it: &Value| {
        ["access_token", "refresh_token"]
            .iter()
            .any(|name| it[name].is_string())
    };
    told.filter(has_one)
        .ok_or_else(|| Failed::Other("INVALID_RESPONSE".to_owned()))
}

fn names_the_grant(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    let final_ones = [
        "invalid_grant",
        "refresh_token_expired",
        "refresh_token_reused",
        "refresh_token_invalidated",
    ];
    final_ones.iter().any(|it| error.contains(it))
}
