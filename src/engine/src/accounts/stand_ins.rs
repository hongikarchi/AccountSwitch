//! What a test hands to the accounts (ADR-052), as `crate::stand_ins` does for all parts.

use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
    process,
    time::Duration,
};

use serde_json::Value;

use crate::stand_ins::given;

/// How far the clock is ahead, in milliseconds: what the file `clock` says, which a test changes
/// while the engine runs.
pub fn clock() -> i64 {
    let ahead = given()["clock"].as_str().map(fs::read_to_string);
    let ahead = ahead.and_then(|it| it.ok()?.trim().parse().ok());
    ahead.unwrap_or(0)
}

/// How long the test has so many minutes take.
pub fn minutes(count: u32) -> Option<Duration> {
    let minute = given()["minute"].as_u64().map(Duration::from_millis);
    minute.map(|it| it * count)
}

/// Whether the notice about a short account is on: while the file `notice` is there. Only until the
/// setup has the switch.
pub fn notice() -> Option<bool> {
    Some(Path::new(given()["notice"].as_str()?).exists())
}

/// Before a login or the list of accounts is written, which `writes.done` counts: the engine ends here,
/// or the write fails, when the file `writes.plan` says so of this one, by its number or its path.
pub fn next_write(file: &Path) -> io::Result<()> {
    let writes = given()["writes"].take();
    let plan = writes["plan"].as_str().map(fs::read_to_string);
    let (Some(Ok(plan)), Some(done)) = (plan, writes["done"].as_str()) else {
        return Ok(());
    };
    let plan: Value = serde_json::from_str(&plan)?;
    let number = fs::read_to_string(done).unwrap_or_default().lines().count();
    let file = file.to_string_lossy();
    let mut done = File::options().create(true).append(true).open(done)?;
    writeln!(done, "{file}")?;
    if plan["end"] == number {
        process::exit(1);
    }
    let refused = plan["refused"].as_array();
    match refused.is_some_and(|it| it.iter().any(|it| *it == number || *it == *file)) {
        true => Err(io::Error::other("as the test says")),
        false => Ok(()),
    }
}

/// Whether Claude Code's login is in the macOS keychain, also where there is none.
pub fn in_keychain() -> Option<bool> {
    match given()["logins"].as_str()? {
        "keychain" => Some(true),
        "files" => Some(false),
        other => panic!("logins: {other}"),
    }
}
