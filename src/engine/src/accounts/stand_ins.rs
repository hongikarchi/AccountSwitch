//! What a test hands to the accounts (ADR-052), as `crate::stand_ins` does for all parts.

use std::{fs, time::Duration};

use crate::stand_ins::given;

/// How far the clock is ahead, in milliseconds: what the file `clock` says, which a test changes
/// while the engine runs.
pub fn clock() -> i64 {
    let ahead = given()["clock"].as_str().map(fs::read_to_string);
    let ahead = ahead.and_then(|it| it.ok()?.trim().parse().ok());
    ahead.unwrap_or(0)
}

/// How often auto switch looks, in place of every minute.
pub fn interval() -> Option<Duration> {
    given()["minute"].as_u64().map(Duration::from_millis)
}

/// Whether Claude Code's login is in the macOS keychain, also where there is none.
pub fn in_keychain() -> Option<bool> {
    match given()["logins"].as_str()? {
        "keychain" => Some(true),
        "files" => Some(false),
        other => panic!("logins: {other}"),
    }
}
