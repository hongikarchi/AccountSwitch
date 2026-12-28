//! Where the app keeps its data (SPEC 2.5): the accounts' folders, and `launch.json`.

use std::{io, path, path::PathBuf};

use crate::programs::{home, local_app_data, variable};

/// `ACCOUNTSWITCH_DATA`, or the platform's folder for the apps of this user.
pub fn data_folder() -> io::Result<PathBuf> {
    match variable("ACCOUNTSWITCH_DATA") {
        Some(chosen) => path::absolute(chosen),
        None => usual_folder(),
    }
}

/// The same, only when it is the copy without logins that `scripts/compare-engines.mjs` made. To look at
/// the accounts of an earlier version writes their list anew, which must not happen to a real one. The
/// script looks for the sentence below in a program before it starts it.
pub fn copied_folder() -> io::Result<PathBuf> {
    let folder = data_folder()?;
    if folder.join("only-a-copy").try_exists()? {
        return Ok(folder);
    }
    let why = "This shows only a copy of a data folder made by scripts/compare-engines.mjs";
    Err(io::Error::other(why))
}

pub fn usual_folder() -> io::Result<PathBuf> {
    let apps = if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else {
        local_app_data()
    };
    path::absolute(apps.join("AccountSwitch"))
}
