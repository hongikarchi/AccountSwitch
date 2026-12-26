//! The shapes the page asks for, and the files behind them. All of it is made up.

use std::{collections::BTreeMap, fs, io, path::Path, process};

use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
pub struct Account {
    pub id: String,
    pub provider: String,
    pub label: String,
}

/// `profiles/profiles.json`.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Accounts {
    pub version: u32,
    pub profiles: Vec<Account>,
    pub active: BTreeMap<String, String>,
    pub removed_defaults: BTreeMap<String, bool>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub auto_switch: bool,
    pub threshold: u32,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_switch: false,
            threshold: 90,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub percent: f64,
    pub resets_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub provider: String,
    pub id: String,
    pub signed_in: bool,
    pub plan: &'static str,
    pub session: Window,
    pub weekly: Window,
    pub state: &'static str,
    pub checked_at: String,
}

/// What the local stand-in for a service answers.
#[derive(Clone, Deserialize)]
pub struct Answer {
    pub five_hour: Window,
    pub seven_day: Window,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub id: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_version: Option<String>,
    pub pinned_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<&'static str>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub platform: &'static str,
    pub supported: bool,
    pub started_at: String,
    pub finished_at: String,
    pub path_source: &'static str,
    pub results: Vec<Checked>,
}

/// A file that is missing or damaged counts as empty.
pub fn read<T: Default + for<'a> Deserialize<'a>>(file: &Path) -> T {
    fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Replaces a file in one step.
pub fn replace(file: &Path, text: &str) -> io::Result<()> {
    let temporary = file.with_extension(format!("{}.tmp", process::id()));
    fs::write(&temporary, text)?;
    fs::rename(&temporary, file)
}
