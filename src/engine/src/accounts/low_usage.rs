//! The notice about a short account (SPEC 3.11, ADR-048): while the Claude account in use runs short, a
//! small file says so. The hook of the skill account-switch reads it before a prompt and has the AI
//! tell the user. The hook leaves a sign of each prompt, by which the account in use is read when
//! nothing else does (SPEC 2.3).

use std::{
    fs,
    io::{self, Write},
    path::Path,
    process,
    time::UNIX_EPOCH,
};

use serde_json::{json, Value};

use super::{
    usage::{Row, LOGIN_EXPIRED},
    usage_answers::Window,
    Accounts, Failed, State,
};
use crate::{
    folder_access::private_file,
    javascript::{now, number, parse_date},
    json,
    programs::Provider,
    setup,
    whole_file::is_missing,
};

/// Percent of the 5-hour or the 7-day limit from which an account runs short.
const LOW: f64 = 90.0;
/// Percent below which another account has room.
const ROOM: f64 = 80.0;
/// How old the last numbers are before a prompt has them read, and how often it can. In milliseconds.
const READ: i64 = 5 * 60_000;
const PROVIDER: Provider = Provider::Claude;

/// Has its own lock, which is taken before that of the state: whether the notice is on is a question
/// to another part, and nobody may ask one while holding the state.
#[derive(Default)]
pub struct LowUsage {
    /// What the file holds; `None` until the one of an earlier start was replaced.
    written: Option<String>,
    /// When a prompt last had the use read, also when that failed.
    read_at: Option<i64>,
}

impl Accounts {
    /// Every minute: the reading that a prompt gives cause for, and then the file.
    pub fn look_at_low_usage(&self) {
        // The next look tries again.
        let _ = self.read_for_prompt();
        self.update_low_usage();
    }

    fn read_for_prompt(&self) -> Result<(), Failed> {
        let sign = self.folder.join("low-usage").join("prompt");
        let changed = fs::metadata(&sign).and_then(|it| it.modified());
        let Ok(prompted) = changed.map(|it| it.duration_since(UNIX_EPOCH).unwrap_or_default())
        else {
            return Ok(());
        };
        fs::remove_file(&sign).map_err(super::at(&sign))?;
        let now = now();
        let is_near = |time: Option<i64>| time.is_some_and(|it| (now - it).abs() < READ);
        let (id, auto_switch) = {
            let state = self.state();
            let id = state.profiles.selected(PROVIDER).to_owned();
            let rows = state.last_usage(PROVIDER);
            let checked_at = rows.into_iter().find(|it| it.id == id);
            let checked_at = checked_at.and_then(|it| parse_date(&it.checked_at?));
            if !is_near(Some(prompted.as_millis() as i64)) || is_near(checked_at) {
                return Ok(());
            }
            (id, state.settings()?.auto_switch)
        };
        let mut low_usage = self.low_usage.lock().unwrap();
        // Auto switch reads by itself, and no reading for a prompt may be what it goes by.
        if is_near(low_usage.read_at) || auto_switch || !is_on() {
            return Ok(());
        }
        low_usage.read_at = Some(now);
        drop(low_usage);
        self.usage_of(PROVIDER, &id, false).map(drop)
    }

    /// Writes the file, or takes it away. Never fails: a notice is not worth an error elsewhere.
    pub fn update_low_usage(&self) {
        let mut low_usage = self.low_usage.lock().unwrap();
        let is_on = is_on();
        let state = self.state();
        if state.ended {
            return;
        }
        let Ok(low) = state.low() else {
            return;
        };
        let text = low.filter(|_| is_on).map(|it| json::compact(&it));
        let text = text.unwrap_or_default();
        if low_usage.written.as_ref() == Some(&text) {
            return;
        }
        // Windows refuses it while the hook reads the file: the next look at the use tries again.
        if write(&self.folder.join("low-usage"), &text).is_ok() {
            low_usage.written = Some(text);
        }
    }
}

fn is_on() -> bool {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::notice() {
        return given;
    }
    setup::low_usage_notice()
}

fn write(folder: &Path, text: &str) -> io::Result<()> {
    let file = folder.join("account.json");
    if text.is_empty() {
        return match fs::remove_file(&file) {
            Err(error) if !is_missing(&error) => Err(error),
            _ => Ok(()),
        };
    }
    fs::create_dir_all(folder)?;
    let temporary = folder.join("account.json.tmp");
    let mut new = private_file();
    let mut new = new
        .write(true)
        .create(true)
        .truncate(true)
        .open(&temporary)?;
    new.write_all(text.as_bytes())?;
    drop(new);
    fs::rename(&temporary, &file)
}

impl State {
    /// The account in use and those with room, or `None` when there is nothing to tell.
    fn low(&self) -> Result<Option<Value>, Failed> {
        let now = now();
        let id = self.profiles.selected(PROVIDER);
        let rows = self.last_usage(PROVIDER);
        let (current, others): (Vec<_>, Vec<_>) = rows.into_iter().partition(|it| it.id == id);
        let Some(current) = current.into_iter().find(|it| it.signed_in) else {
            return Ok(None);
        };
        let limits = [
            ("fiveHour", &current.session),
            ("sevenDay", &current.weekly),
        ];
        let limits = limits.into_iter().filter_map(|(limit, window)| {
            let Window {
                percent, resets_at, ..
            } = window.as_ref()?;
            let resets_at = resets_at.as_ref().filter(|_| *percent >= LOW)?;
            let percent = number(*percent);
            Some(json!({ "limit": limit, "usedPercent": percent, "resetsAt": resets_at }))
        });
        let limits: Vec<_> = limits.collect();
        if limits.is_empty() {
            return Ok(None);
        }
        let settings = self.settings()?;
        // Auto switch sees to it by itself, unless its last try failed or it has nowhere to go.
        let failure = &self.auto_switch.failure;
        let has_failed = matches!(failure, Some((provider, _)) if *provider == PROVIDER);
        let threshold = settings.threshold;
        if settings.auto_switch
            && !has_failed
            && (current.load() < threshold || others.iter().any(|it| it.has_room(threshold, now)))
        {
            return Ok(None);
        }
        let name = |id: &str| {
            self.profiles
                .label(PROVIDER, id)
                .unwrap_or("기본 계정")
                .to_owned()
        };
        let mut with_room: Vec<_> = self
            .profiles
            .ids(PROVIDER)
            .into_iter()
            .filter(|it| it != id)
            .filter_map(|id| Some((name(&id), room(others.iter().find(|it| it.id == id), now)?)))
            .collect();
        let used = |(_, room): &(String, Room)| room.used.unwrap_or_default();
        with_room.retain(|it| used(it) < ROOM);
        with_room.sort_by(|a, b| used(a).total_cmp(&used(b)));
        let with_room = with_room.into_iter().map(|(name, room)| {
            let mut other = json!({ "name": name });
            if let Some(checked_at) = room.checked_at {
                other["checkedAt"] = checked_at.into();
            }
            if let Some(used) = room.used {
                other["usedPercent"] = number(used);
            }
            other
        });
        let mut low = json!({ "pid": process::id(), "id": id, "name": name(id) });
        if let Some(checked_at) = &current.checked_at {
            low["checkedAt"] = checked_at.as_str().into();
        }
        low["limits"] = limits.into();
        low["others"] = with_room.collect();
        Ok(Some(low))
    }
}

#[derive(Default)]
struct Room {
    /// When the numbers were read; missing when they are not known.
    checked_at: Option<String>,
    /// Percent of the fuller limit; missing when what was used has refilled since.
    used: Option<f64>,
}

/// `None` for an account that cannot be used without signing in first.
fn room(row: Option<&Row>, now: i64) -> Option<Room> {
    let Some(row) = row else {
        return Some(Room::default());
    };
    let is_past = |time: &Option<String>| {
        let time = time.as_deref().and_then(parse_date);
        time.is_some_and(|it| it <= now)
    };
    if !row.signed_in || row.error.as_deref() == Some(LOGIN_EXPIRED) || is_past(&row.login_ends_at)
    {
        return None;
    }
    let limits: Vec<_> = [&row.session, &row.weekly].into_iter().flatten().collect();
    if limits.is_empty() {
        return Some(Room::default());
    }
    let open: Vec<_> = limits.iter().filter(|it| !is_past(&it.resets_at)).collect();
    let used = open.iter().map(|it| it.percent).fold(0.0, f64::max);
    Some(Room {
        checked_at: row.checked_at.clone(),
        used: (used != 0.0 || open.len() == limits.len()).then_some(used),
    })
}
