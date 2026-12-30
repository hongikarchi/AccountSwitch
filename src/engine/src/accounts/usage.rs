//! The use of each account (SPEC 2.3): who is signed in, by the files of its CLI, and what the service
//! says about the limits. The numbers are kept for a while, for the services want to be asked seldom.

use std::{collections::HashMap, fs, path::Path, sync::MutexGuard, thread, time::Duration};

use serde_json::{json, Value};

use super::{
    at,
    login_files::{claims_of, claude_login, CODEX_CLAIMS},
    profiles::Profiles,
    renewal::Renewed,
    usage_answers::{first_end, of_claude, of_codex, Model, Resets, Told, Window},
    Accounts, Failed, State, ACCOUNTS,
};
use crate::{
    https::ask,
    javascript::{iso, now, number, parse_date},
    json,
    programs::{home, Provider},
    whole_file::write_whole,
};

const CLAUDE_USAGE: &str = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE: &str = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_RESETS: &str = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const LIMIT: Duration = Duration::from_secs(10);
// In milliseconds. Claude's address allows about 30 questions an hour for an account.
const USUAL_INTERVAL: f64 = 3.0 * 60_000.0;
const FORCED_INTERVAL: f64 = 60_000.0;
/// The least wait after a service said that it was asked too often (429).
const REFUSED: f64 = 5.0 * 60_000.0;
/// So far below the threshold of auto switch an account must be to be switched to, in percent: two
/// near it would take turns.
const DISTANCE: f64 = 10.0;
/// How long the last numbers of an account count for auto switch that could not be read since.
const UNREAD: i64 = 10 * 60_000;
/// A login that was not renewed is not tried again for so long, when the service refused it and when
/// something else went wrong.
const AFTER_EXPIRED: i64 = 60 * 60_000;
const AFTER_FAILED: i64 = 15 * 60_000;
pub const LOGIN_EXPIRED: &str = "LOGIN_EXPIRED";

#[derive(Default)]
pub struct Usage {
    /// What was read last of each account, old or not.
    rows: HashMap<String, Row>,
    people: HashMap<String, Person>,
    /// Why a login was not renewed, and until when that counts.
    not_renewed: HashMap<String, (Renewed, i64)>,
}

/// An account as the page gets it, and when it was asked about.
#[derive(Clone)]
pub struct Row {
    provider: Provider,
    pub id: String,
    pub signed_in: bool,
    email: Option<String>,
    plan: Option<Value>,
    /// Claude: when the login itself ends and has to be signed in again.
    pub login_ends_at: Option<String>,
    pub session: Option<Window>,
    pub weekly: Option<Window>,
    models: Vec<Model>,
    resets: Option<Resets>,
    limit_reached: bool,
    pub checked_at: Option<String>,
    state: &'static str,
    pub error: Option<String>,
    asked_at: Option<i64>,
    /// The service wants no question for so long.
    wait: f64,
    /// Until then the address of the saved resets is left alone.
    resets_wait_until: f64,
}

impl Row {
    /// What the files of the CLI say, without asking the service or renewing anything.
    pub fn by_files(profiles: &Profiles, provider: Provider, id: &str) -> Result<Self, Failed> {
        let login = Login::of(profiles, provider, id)?;
        let mut row = Self::of(provider, id, &login)?;
        if row.signed_in {
            row.state = match login.ended_before(now()) {
                true => "token-expired",
                false => "signed-in",
            };
        }
        Ok(row)
    }

    /// Whether the user has to sign in again.
    pub fn is_signed_out(&self, now: i64) -> bool {
        let ends_at = self.login_ends_at.as_deref().and_then(parse_date);
        !self.signed_in
            || self.error.as_deref() == Some(LOGIN_EXPIRED)
            || ends_at.is_some_and(|it| it < now)
    }

    /// Whether the login has to be renewed, and the service has not said yet whether it is.
    pub fn is_undecided(&self) -> bool {
        self.state == "token-expired" && self.error.as_deref() != Some(LOGIN_EXPIRED)
    }

    fn of(provider: Provider, id: &str, login: &Login) -> Result<Self, Failed> {
        let ends = login
            .ends_at
            .filter(|it| *it != 0.0)
            .map(|it| iso(it).ok_or_else(|| Failed::Other("Invalid time value".to_owned())));
        Ok(Self {
            provider,
            id: id.to_owned(),
            signed_in: login.token.is_some(),
            email: login.person.email.clone(),
            plan: login.plan.clone(),
            login_ends_at: ends.transpose()?,
            session: None,
            weekly: None,
            models: Vec::new(),
            resets: None,
            limit_reached: false,
            checked_at: None,
            state: "signed-out",
            error: None,
            asked_at: None,
            wait: 0.0,
            resets_wait_until: 0.0,
        })
    }

    /// The numbers so far, for who is signed in now.
    fn with_numbers_of(self, last: Option<Self>) -> Self {
        let Some(last) = last else {
            return self;
        };
        Self {
            signed_in: self.signed_in,
            email: self.email,
            plan: self.plan,
            login_ends_at: self.login_ends_at.or(last.login_ends_at),
            ..last
        }
    }

    pub fn row(&self) -> Value {
        let mut row = json!({
            "provider": self.provider.id(),
            "id": self.id,
            "signedIn": self.signed_in,
        });
        let text = |it: &Option<String>| it.clone().map(Value::from);
        let models: Vec<_> = self.models.iter().map(Model::row).collect();
        for (name, value) in [
            ("email", text(&self.email)),
            ("plan", self.plan.clone()),
            ("loginEndsAt", text(&self.login_ends_at)),
            ("session", self.session.as_ref().map(Window::row)),
            ("weekly", self.weekly.as_ref().map(Window::row)),
            ("models", (!models.is_empty()).then(|| models.into())),
            ("resetCredits", self.resets.as_ref().map(Resets::row)),
            ("limitReached", Some(self.limit_reached.into())),
            ("checkedAt", text(&self.checked_at)),
            ("state", Some(self.state.into())),
            ("error", text(&self.error)),
        ] {
            if let Some(value) = value {
                row[name] = value;
            }
        }
        row
    }

    /// The use that counts, in percent: the higher one of the 5-hour and the 7-day window.
    pub fn load(&self) -> f64 {
        if self.limit_reached {
            return f64::INFINITY;
        }
        let both = [&self.session, &self.weekly].into_iter().flatten();
        both.map(|it| it.percent).fold(0.0, f64::max)
    }

    /// Whether auto switch can go to this account.
    pub fn has_room(&self, threshold: f64, now: i64) -> bool {
        let checked_at = self.checked_at.as_deref().and_then(parse_date);
        let is_recent = checked_at.is_some_and(|it| (now - it).abs() < UNREAD);
        self.signed_in
            // It looks signed in, but fails when it is used.
            && self.error.as_deref() != Some(LOGIN_EXPIRED)
            && (self.session.is_some() || self.weekly.is_some())
            && (self.state == "ok" || is_recent)
            && self.load() < threshold - DISTANCE
    }
}

/// Who is signed in, and with what, by the CLI's own files.
#[derive(Default)]
struct Login {
    person: Person,
    /// No empty one.
    token: Option<String>,
    expires_at: Option<f64>,
    ends_at: Option<f64>,
    plan: Option<Value>,
}

#[derive(Clone, Default, PartialEq)]
struct Person {
    email: Option<String>,
    account: Option<String>,
}

impl Person {
    fn is_known(&self) -> bool {
        let both = [&self.email, &self.account];
        both.into_iter().flatten().any(|it| !it.is_empty())
    }
}

impl Login {
    fn of(profiles: &Profiles, provider: Provider, id: &str) -> Result<Self, Failed> {
        let folder = profiles.directory(provider, id)?;
        let folder = folder.as_deref();
        let login = match provider {
            Provider::Claude => Self::of_claude(folder),
            Provider::Codex => Self::of_codex(folder),
        };
        Ok(login)
    }

    fn of_claude(folder: Option<&Path>) -> Self {
        // One that cannot be read, such as in a locked keychain, shows the account as signed out.
        let login = claude_login(folder).ok().flatten().and_then(|login| {
            let time = |name| login.get(name).map(|it| it.as_f64().ok_or(()));
            let plan = login.get("subscriptionType");
            if plan.is_some_and(|it| !it.is_string()) {
                return None;
            }
            Some(Self {
                token: login.get("accessToken")?.as_str().map(str::to_owned),
                expires_at: time("expiresAt").transpose().ok()?,
                ends_at: time("refreshTokenExpiresAt").transpose().ok()?,
                plan: plan.cloned(),
                ..Self::default()
            })
            .filter(|it| it.token.is_some())
        });
        let config = folder
            .map_or_else(home, Path::to_owned)
            .join(".claude.json");
        let config = read_json(&config);
        let account = config.as_ref().and_then(|it| it.get("oauthAccount"));
        let email = account.and_then(|it| it.get("emailAddress")?.as_str());
        let mut login = login.unwrap_or_default();
        login.token = login.token.filter(|it| !it.is_empty());
        login.person.email = email.map(str::to_owned);
        login
    }

    fn of_codex(folder: Option<&Path>) -> Self {
        let own = folder.map_or_else(|| home().join(".codex"), Path::to_owned);
        let login = read_json(&own.join("auth.json"));
        let token = |name| login.as_ref()?.get("tokens")?.get(name)?.as_str();
        let names = ["access_token", "account_id", "id_token"];
        let [Some(access), Some(account), Some(id)] = names.map(token) else {
            return Self::default();
        };
        let claims = claims_of(id).unwrap_or_default();
        let ends = claims_of(access).and_then(|it| it.get("exp")?.as_f64());
        let plan = claims
            .get(CODEX_CLAIMS)
            .and_then(|it| it.get("chatgpt_plan_type"));
        Self {
            person: Person {
                email: claims
                    .get("email")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                account: Some(account.to_owned()),
            },
            token: Some(access.to_owned()).filter(|it| !it.is_empty()),
            expires_at: ends.map(|it| it * 1000.0),
            ends_at: None,
            plan: plan.cloned(),
        }
    }

    fn is_same(&self, other: &Self) -> bool {
        self.person == other.person && self.token == other.token
    }

    fn ended_before(&self, now: i64) -> bool {
        let ends = self.expires_at.filter(|it| *it != 0.0);
        ends.is_some_and(|it| it < now as f64)
    }
}

fn read_json(file: &Path) -> Option<Value> {
    json::parse(&fs::read(file).ok()?).ok()
}

pub struct Settings {
    pub auto_switch: bool,
    pub threshold: f64,
}

impl Settings {
    pub fn row(&self) -> Value {
        json!({ "autoSwitch": self.auto_switch, "threshold": number(self.threshold) })
    }
}

/// Percent from which auto switch leaves an account.
pub fn is_threshold(value: f64) -> bool {
    (50.0..=100.0).contains(&value) && value.fract() == 0.0
}

impl State {
    pub fn settings(&self) -> Result<Settings, Failed> {
        let saved = read_json(&self.profiles.root.join("usage-settings.json"));
        let saved = saved
            .filter(|it| !it.is_null())
            .unwrap_or_else(|| json!({}));
        let invalid = || Failed::Known("INVALID_INPUT");
        let saved = saved.as_object().ok_or_else(invalid)?;
        let auto_switch = saved.get("autoSwitch").map_or(Some(false), Value::as_bool);
        let threshold = saved.get("threshold").map_or(Some(90.0), Value::as_f64);
        Ok(Settings {
            auto_switch: auto_switch.ok_or_else(invalid)?,
            threshold: threshold
                .filter(|it| is_threshold(*it))
                .ok_or_else(invalid)?,
        })
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), Failed> {
        let file = self.profiles.root.join("usage-settings.json");
        write_whole(&file, &json::compact(&settings.row())).map_err(at(&file))
    }

    /// What was read last of the accounts of a service. Asks nobody.
    pub fn last_usage(&self, provider: Provider) -> Vec<Row> {
        let ids = self.profiles.ids(provider).into_iter();
        ids.filter_map(|id| self.usage.rows.get(&key(provider, &id)).cloned())
            .collect()
    }
}

impl Usage {
    fn keep(&mut self, key: &str, row: Row) -> Row {
        self.rows.insert(key.to_owned(), row.clone());
        row
    }
}

fn key(provider: Provider, id: &str) -> String {
    format!("{}:{id}", provider.id())
}

/// Where auto switch goes from the account in use.
pub struct Choice {
    pub to: String,
    /// The account in use cannot be used at all.
    pub is_limited: bool,
}

impl Accounts {
    /// The use of one account, from the service when the last numbers are old. It is that of whoever is
    /// signed in when it is given, also when that changed on the way.
    pub fn usage_of(&self, provider: Provider, id: &str, forced: bool) -> Result<Row, Failed> {
        let key = key(provider, id);
        loop {
            let mut state = self.state();
            let mut login = Login::of(&state.profiles, provider, id)?;
            let usage = &mut state.usage;
            // The numbers of somebody else are not theirs. A file that cannot be read just now names
            // nobody, and that is not somebody else.
            if login.person.is_known() {
                let before = usage.people.insert(key.clone(), login.person.clone());
                if before.as_ref() != Some(&login.person) {
                    usage.rows.remove(&key);
                }
            }
            let last = usage.rows.get(&key).cloned();
            let row = Row::of(provider, id, &login)?;
            if login.token.is_none() {
                return Ok(usage.keep(&key, row));
            }
            let least = if forced {
                FORCED_INTERVAL
            } else {
                USUAL_INTERVAL
            };
            let is_new = |last: &Row| {
                // Numbers from before the clock was put back are old, not from the future.
                let age = last.asked_at.map(|it| (now() - it).abs() as f64);
                age.is_some_and(|it| it < last.wait.max(least))
            };
            if last.as_ref().is_some_and(is_new) {
                return Ok(row.with_numbers_of(last));
            }
            if login.ended_before(now()) {
                let Some(renewed) = self.renew(state, provider, id, &key) else {
                    continue;
                };
                state = self.state();
                let login_now = Login::of(&state.profiles, provider, id)?;
                if login_now.person.is_known() && login_now.person != login.person {
                    continue;
                }
                if renewed == Renewed::Refreshed {
                    login = login_now;
                }
                if login.expires_at.is_none_or(|it| it == 0.0) || login.ended_before(now()) {
                    let mut row = row.with_numbers_of(last);
                    row.state = "token-expired";
                    if renewed == Renewed::Expired {
                        row.error = Some(LOGIN_EXPIRED.to_owned());
                    }
                    return Ok(state.usage.keep(&key, row));
                }
            }
            // One question for a login at a time; somebody else who signed in meanwhile does not wait.
            let login_ = login.token.as_deref().unwrap_or_default();
            let Some(turn) = self.turn(state, format!("ask about {key} {login_}")) else {
                continue;
            };
            let checked_at = iso(now() as f64);
            let told = ask_service(provider, &login);
            let mut state = self.state();
            let row = match told {
                Ok(told) => {
                    let last = last.map(|it| (it.resets, it.resets_wait_until));
                    let (before, resets_wait_until) = last.unwrap_or_default();
                    // The date so far stands until the next answer about it.
                    let count = told.resets.as_ref().map(|it| it.count);
                    let before = before.filter(|it| Some(it.count) == count);
                    Row {
                        email: told.email.or(row.email),
                        plan: told.plan.map(Value::from).or(row.plan),
                        session: told.session,
                        weekly: told.weekly,
                        models: told.models,
                        resets: before.or(told.resets),
                        limit_reached: told.limit_reached,
                        checked_at,
                        state: "ok",
                        asked_at: Some(now()),
                        resets_wait_until,
                        ..row
                    }
                }
                Err((error, wait)) => Row {
                    state: "error",
                    error: Some(error),
                    asked_at: Some(now()),
                    wait,
                    ..row.with_numbers_of(last)
                },
            };
            let is_same = Login::of(&state.profiles, provider, id)?.is_same(&login);
            let row = is_same.then(|| state.usage.keep(&key, row));
            drop(state);
            drop(turn);
            if let Some(row) = row {
                let may_ask = now() as f64 >= row.resets_wait_until;
                if row.state == "ok" && row.resets.is_some() && may_ask {
                    let id = id.to_owned();
                    // Nobody waits for it, and what goes wrong there changes nothing here.
                    thread::spawn(move || {
                        if let Some(accounts) = ACCOUNTS.get() {
                            accounts.read_reset_date(provider, &id, &login);
                        }
                    });
                }
                return Ok(row);
            }
        }
    }

    /// When the first of the saved resets ends, for the numbers kept of that login.
    fn read_reset_date(&self, provider: Provider, id: &str, login: &Login) {
        let told = ask_at(CODEX_RESETS, provider, login);
        let (expires_at, wait_until) = match told {
            Ok(answer) => (first_end(&answer, now()).unwrap_or_default(), 0.0),
            Err((_, wait)) if wait > 0.0 => (None, now() as f64 + wait),
            Err(_) => (None, 0.0),
        };
        let mut state = self.state();
        let login_now = Login::of(&state.profiles, provider, id);
        if !login_now.is_ok_and(|it| it.is_same(login)) {
            return;
        }
        let Some(row) = state.usage.rows.get_mut(&key(provider, id)) else {
            return;
        };
        if let Some(resets) = &mut row.resets {
            resets.expires_at = expires_at;
            row.resets_wait_until = wait_until;
        }
    }

    /// Renews a login that has ended, unless that failed a short while ago. `None` when another thread
    /// was at it: then what counts is to be read again.
    fn renew(
        &self,
        state: MutexGuard<State>,
        provider: Provider,
        id: &str,
        key: &str,
    ) -> Option<Renewed> {
        match state.usage.not_renewed.get(key) {
            Some((renewed, until)) if now() < *until => return Some(*renewed),
            _ => {}
        }
        let turn = self.turn(state, format!("renew {key}"))?;
        let renewed = self.renew_login(provider, id);
        let wait = match renewed {
            Renewed::Expired => Some(AFTER_EXPIRED),
            Renewed::Failed => Some(AFTER_FAILED),
            Renewed::Refreshed | Renewed::Not => None,
        };
        let mut state = self.state();
        let not_renewed = &mut state.usage.not_renewed;
        match wait {
            Some(wait) => drop(not_renewed.insert(key.to_owned(), (renewed, now() + wait))),
            None => drop(not_renewed.remove(key)),
        }
        drop(state);
        drop(turn);
        Some(renewed)
    }

    /// Every account of both services, one after the other.
    pub fn usage_of_all(&self, forced: bool) -> Result<Vec<Row>, Failed> {
        let ids = |provider| {
            let ids = self.state().profiles.ids(provider);
            ids.into_iter().map(move |id| (provider, id))
        };
        let all: Vec<_> = Provider::ALL.into_iter().flat_map(ids).collect();
        let all = all
            .iter()
            .map(|(provider, id)| self.usage_of(*provider, id, forced));
        all.collect()
    }

    /// Where to go from the account in use when it is signed out, limited or at the threshold: to the
    /// one that is used least among those with room. `None`: stay.
    pub fn choose(&self, provider: Provider, current: &str) -> Result<Option<Choice>, Failed> {
        let settings = self.state().settings()?;
        if !settings.auto_switch {
            return Ok(None);
        }
        let in_use = self.usage_of(provider, current, false)?;
        if in_use.signed_in && in_use.load() < settings.threshold {
            return Ok(None);
        }
        let mut ids = self.state().profiles.ids(provider);
        ids.retain(|id| id != current);
        let others: Result<Vec<_>, _> = thread::scope(|scope| {
            let asked = ids.iter();
            let asked = asked.map(|id| scope.spawn(move || self.usage_of(provider, id, false)));
            let asked: Vec<_> = asked.collect();
            let gone = |_| Err(Failed::Other("a question for the use failed".to_owned()));
            let others = asked.into_iter().map(|it| it.join().unwrap_or_else(gone));
            others.collect()
        });
        let mut others = others?;
        others.retain(|it| it.has_room(settings.threshold, now()));
        // The first one of those with the least.
        let best = others
            .into_iter()
            .min_by(|a, b| a.load().total_cmp(&b.load()));
        Ok(best.map(|best| Choice {
            to: best.id,
            is_limited: !in_use.signed_in || in_use.load() >= 100.0,
        }))
    }
}

/// Why there is no answer, and how long the service wants no other question.
type NoAnswer = (String, f64);

fn ask_service(provider: Provider, login: &Login) -> Result<Told, NoAnswer> {
    let told = match provider {
        Provider::Claude => of_claude(&ask_at(CLAUDE_USAGE, provider, login)?),
        Provider::Codex => of_codex(&ask_at(CODEX_USAGE, provider, login)?),
    };
    told.map_err(|error| (error.to_owned(), 0.0))
}

fn ask_at(address: &str, provider: Provider, login: &Login) -> Result<Vec<u8>, NoAnswer> {
    let bearer = format!("Bearer {}", login.token.as_deref().unwrap_or_default());
    let authorization = ("Authorization", bearer.as_str());
    let answer = match provider {
        Provider::Claude => {
            let beta = ("anthropic-beta", "oauth-2025-04-20");
            ask(address, &[authorization, beta], None, LIMIT)
        }
        Provider::Codex => {
            let account = login.person.account.as_deref().unwrap_or_default();
            let account = ("ChatGPT-Account-Id", account);
            let program = ("User-Agent", "codex_cli_rs");
            ask(address, &[authorization, account, program], None, LIMIT)
        }
    };
    let answer = answer.map_err(|error| {
        // In the words of the Node engine; the error itself could name what was sent.
        let is_late = error.to_string().starts_with("timeout");
        let text = match is_late {
            true => "The operation was aborted due to timeout",
            false => "fetch failed",
        };
        (text.to_owned(), 0.0)
    })?;
    match answer.status {
        200..=299 => Ok(answer.body),
        429 => {
            let wait = wait_told(answer.retry_after.as_deref().unwrap_or_default(), now());
            Err(("HTTP_429".to_owned(), wait))
        }
        status => Err((format!("HTTP_{status}"), 0.0)),
    }
}

/// Seconds or a date. Nothing, 0 and what is neither give the least wait.
fn wait_told(retry_after: &str, now: i64) -> f64 {
    let is_count = !retry_after.is_empty() && retry_after.bytes().all(|it| it.is_ascii_digit());
    let told = match is_count {
        true => retry_after
            .parse()
            .ok()
            .map(|seconds: f64| seconds * 1000.0),
        false => parse_date(retry_after).map(|date| (date - now) as f64),
    };
    told.unwrap_or_default().max(REFUSED)
}
