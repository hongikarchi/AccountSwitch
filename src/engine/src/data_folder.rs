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

pub fn usual_folder() -> io::Result<PathBuf> {
    let apps = if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else {
        local_app_data()
    };
    path::absolute(apps.join("AccountSwitch"))
}
