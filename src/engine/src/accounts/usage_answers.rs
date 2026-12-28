//! What the services answer about the use of an account (SPEC 2.3). Their addresses are undocumented
//! ones: an answer of another form than the known one is an error, not a guess.

use serde_json::{json, Value};

use crate::{
    javascript::{characters, iso, number, parse_date},
    json,
};

/// A window of a week or longer is the weekly limit.
const ALMOST_A_WEEK: f64 = 6.0 * 86_400.0;
const FULL: f64 = 100.0;
const MOST_MODELS: usize = 8;
const MOST_MODEL_NAME: usize = 40;

#[derive(Clone)]
pub struct Window {
    pub percent: f64,
    pub resets_at: Option<String>,
    /// Codex: how long the service says this window is.
    seconds: Option<f64>,
}

impl Window {
    /// As the page gets it.
    pub fn row(&self) -> Value {
        let mut row = json!({ "percent": number(self.percent), "resetsAt": self.resets_at });
        if let Some(seconds) = self.seconds {
            row["windowSeconds"] = number(seconds);
        }
        row
    }
}

#[derive(Default)]
pub struct Told {
    /// Claude: the 5-hour window. Codex: its shorter one when it has one.
    pub session: Option<Window>,
    pub weekly: Option<Window>,
    /// Claude: the weekly limits of single models.
    pub models: Vec<Model>,
    /// ChatGPT: without a date.
    pub resets: Option<Resets>,
    pub limit_reached: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
}

#[derive(Clone)]
pub struct Model {
    name: String,
    window: Window,
}

impl Model {
    pub fn row(&self) -> Value {
        let Window {
            percent, resets_at, ..
        } = &self.window;
        json!({ "name": self.name, "percent": number(*percent), "resetsAt": resets_at })
    }
}

/// The saved resets of the limits. They are only shown.
#[derive(Clone)]
pub struct Resets {
    pub count: f64,
    /// When the first of them ends.
    pub expires_at: Option<String>,
}

impl Resets {
    pub fn row(&self) -> Value {
        let mut row = json!({ "count": number(self.count) });
        if let Some(expires_at) = &self.expires_at {
            row["expiresAt"] = expires_at.as_str().into();
        }
        row
    }
}

const NOT_KNOWN: &str = "INVALID_RESPONSE";
type Read<T> = Result<T, &'static str>;

pub fn of_claude(answer: &[u8]) -> Read<Told> {
    let answer = object(answer)?;
    let window = |name| {
        let Some(window) = there(&answer, name) else {
            return Ok(None);
        };
        let resets_at = there(window, "resets_at");
        if resets_at.is_some_and(|it| !it.is_string()) {
            return Err(NOT_KNOWN);
        }
        Ok(Some(Window {
            percent: float(window, "utilization").ok_or(NOT_KNOWN)?,
            resets_at: time(resets_at)?,
            seconds: None,
        }))
    };
    let (session, weekly) = (window("five_hour")?, window("seven_day")?);
    // Only the newer list `limits` has them; an entry of another form is passed over.
    let limits = answer.get("limits").and_then(Value::as_array);
    let models = limits
        .into_iter()
        .flatten()
        .filter_map(model)
        .take(MOST_MODELS);
    let models = models.map(|(name, percent, resets_at)| {
        let window = Window {
            percent,
            resets_at: time(resets_at)?,
            seconds: None,
        };
        let name = name.to_owned();
        Ok(Model { name, window })
    });
    let models: Read<_> = models.collect();
    let is_full = |it: &Option<Window>| it.as_ref().is_some_and(|it| it.percent >= FULL);
    Ok(Told {
        limit_reached: is_full(&session) || is_full(&weekly),
        models: models?,
        session,
        weekly,
        ..Told::default()
    })
}

fn model(limit: &Value) -> Option<(&str, f64, Option<&Value>)> {
    let name = limit
        .get("scope")?
        .get("model")?
        .get("display_name")?
        .as_str()?;
    let resets_at = there(limit, "resets_at");
    let is_time = resets_at.is_none_or(|it| it.is_string() || it.is_number());
    let is_known = is_time && (1..=MOST_MODEL_NAME).contains(&characters(name));
    is_known.then_some((name, float(limit, "percent")?, resets_at))
}

pub fn of_codex(answer: &[u8]) -> Read<Told> {
    let answer = object(answer)?;
    let text = |name| optional(answer.get(name), |it| it.as_str().map(str::to_owned));
    let mut told = Told {
        email: text("email")?,
        plan: text("plan_type")?,
        resets: resets(&answer),
        ..Told::default()
    };
    let Some(limits) = there(&answer, "rate_limit") else {
        return Ok(told);
    };
    if !limits.is_object() {
        return Err(NOT_KNOWN);
    }
    let reached = optional(limits.get("limit_reached"), Value::as_bool)?;
    told.limit_reached = reached == Some(true);
    let mut windows = Vec::new();
    for name in ["primary_window", "secondary_window"] {
        let Some(window) = there(limits, name) else {
            continue;
        };
        let resets_at = there(window, "reset_at");
        if resets_at.is_some_and(|it| !it.is_number()) {
            return Err(NOT_KNOWN);
        }
        let seconds = optional(window.get("limit_window_seconds"), Value::as_f64)?;
        windows.push(Window {
            percent: float(window, "used_percent").ok_or(NOT_KNOWN)?,
            resets_at: time(resets_at)?,
            seconds: seconds.filter(|it| *it != 0.0),
        });
    }
    // One or two windows, in either order.
    let is_weekly = |it: &Window| it.seconds.is_some_and(|it| it >= ALMOST_A_WEEK);
    told.weekly = windows
        .iter()
        .position(is_weekly)
        .map(|at| windows.remove(at));
    told.session = windows.into_iter().next();
    Ok(told)
}

/// Of another form it is not known, and no reason to lose the usage.
fn resets(answer: &Value) -> Option<Resets> {
    let count = float(answer.get("rate_limit_reset_credits")?, "available_count")?;
    (count > 0.0 && count.fract() == 0.0).then_some(Resets {
        count,
        expires_at: None,
    })
}

/// When the first of the saved resets ends that can still be used, if one of them ends.
pub fn first_end(answer: &[u8], now: i64) -> Read<Option<String>> {
    let answer = object(answer)?;
    let credits = answer.get("credits").and_then(Value::as_array);
    let mut first: Option<String> = None;
    for credit in credits.ok_or(NOT_KNOWN)? {
        let status = credit.get("status").and_then(Value::as_str);
        let expires_at = there(credit, "expires_at");
        if expires_at.is_some_and(|it| !it.is_string()) {
            return Err(NOT_KNOWN);
        }
        if status.ok_or(NOT_KNOWN)? != "available" {
            continue;
        }
        let end = time(expires_at)?.filter(|it| parse_date(it).is_some_and(|it| it > now));
        first = first.into_iter().chain(end).min();
    }
    Ok(first)
}

fn object(answer: &[u8]) -> Read<Value> {
    let answer = json::parse(answer).ok().filter(Value::is_object);
    answer.ok_or(NOT_KNOWN)
}

/// A field that may be missing or `null`.
fn there<'a>(object: &'a Value, name: &str) -> Option<&'a Value> {
    object.get(name).filter(|it| !it.is_null())
}

/// One that may be missing, but not of another kind.
fn optional<T>(value: Option<&Value>, read: impl Fn(&Value) -> Option<T>) -> Read<Option<T>> {
    value.map(|it| read(it).ok_or(NOT_KNOWN)).transpose()
}

fn float(object: &Value, name: &str) -> Option<f64> {
    object.get(name)?.as_f64()
}

/// Seconds since 1970, or a date.
fn time(told: Option<&Value>) -> Read<Option<String>> {
    let time = match told {
        None => return Ok(None),
        Some(Value::String(date)) if date.is_empty() => return Ok(None),
        Some(Value::String(date)) => parse_date(date).map(|it| it as f64),
        Some(seconds) => seconds.as_f64().map(|it| it * 1000.0),
    };
    time.and_then(iso).map(Some).ok_or("Invalid time value")
}
