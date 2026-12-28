//! Where a login is, and what of it moves when an account is chosen (SPEC 2.2). Only the login (and
//! what the CLI remembers about that account) moves; settings, history and other keys stay.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde_json::{Map, Value};

use super::{at, keychain, write, Failed};
use crate::{
    javascript::{is_space, lines},
    json,
    programs::{home, Provider},
    whole_file::{is_missing, is_there},
};

const MOST_FILE: u64 = 16 * 1024 * 1024;
pub const CLAUDE_LOGIN: &str = "claudeAiOauth";
/// The signed-in account, and what Claude Code remembers about it or its organization (usage, models,
/// plan and privacy settings): left behind, another account would show them until they are fetched
/// again.
const CLAUDE_ACCOUNT: &[&str] = &[
    "oauthAccount",
    "cachedUsageUtilization",
    "cachedExtraUsageDisabledReason",
    "passesEligibilityCache",
    "modelAccessCache",
    "orgModelDefaultCache",
    "additionalModelOptionsCache",
    "additionalModelOptionsAnsweredAt",
    "additionalModelCostsCache",
    "penguinModeOrgEnabled",
    "groveConfigCache",
    "metricsStatusCache",
    "githubWebConnectionStatusCache",
    "cachedArtifactRoster",
];

pub type Fields = Map<String, Value>;

/// One piece of a login: some keys of a JSON file that holds more, a whole one, or (macOS) some keys
/// of Claude Code's keychain item, which holds what `.credentials.json` holds elsewhere.
#[derive(Clone, Copy, PartialEq)]
pub enum Part {
    Keychain,
    ClaudeCredentials,
    ClaudeConfig,
    CodexAuth,
}

enum Place {
    File(PathBuf),
    Item(String),
}

impl Part {
    /// In the order in which a switch writes them.
    pub fn of(provider: Provider) -> &'static [Self] {
        match provider {
            Provider::Codex => &[Self::CodexAuth],
            // The file too, which Claude Code uses when the keychain cannot be.
            Provider::Claude if in_keychain() => {
                &[Self::Keychain, Self::ClaudeCredentials, Self::ClaudeConfig]
            }
            Provider::Claude => &[Self::ClaudeCredentials, Self::ClaudeConfig],
        }
    }

    /// Those that hold the tokens, in the order in which the CLI looks at them.
    pub fn with_tokens(provider: Provider) -> impl Iterator<Item = Self> {
        let parts = Self::of(provider).iter().copied();
        parts.filter(|it| *it != Self::ClaudeConfig)
    }

    fn keys(self) -> Option<&'static [&'static str]> {
        match self {
            Self::Keychain | Self::ClaudeCredentials => Some(&[CLAUDE_LOGIN]),
            Self::ClaudeConfig => Some(CLAUDE_ACCOUNT),
            Self::CodexAuth => None,
        }
    }

    /// In the folder of an account, which the CLI could use as it is, or (`None`) where a plain
    /// `claude` or `codex` has it.
    fn place(self, folder: Option<&Path>) -> Place {
        let (of_home, name) = match self {
            Self::Keychain => return Place::Item(keychain::item_of(folder)),
            Self::ClaudeCredentials => (".claude", ".credentials.json"),
            // Next to Claude Code's own folder, but inside one that it is given.
            Self::ClaudeConfig => ("", ".claude.json"),
            Self::CodexAuth => (".codex", "auth.json"),
        };
        let folder = folder.map_or_else(|| home().join(of_home), Path::to_owned);
        Place::File(folder.join(name))
    }

    pub fn read(self, folder: Option<&Path>) -> Result<Option<Fields>, Failed> {
        let Some(all) = load(&self.place(folder))? else {
            return Ok(None);
        };
        let Some(keys) = self.keys() else {
            return Ok(Some(all));
        };
        let own = |key: &&str| Some(((*key).to_owned(), all.get(*key)?.clone()));
        Ok(Some(keys.iter().filter_map(own).collect()))
    }

    /// Writes it, and keeps every other key of what it shares a file with. A key or a whole file that
    /// is not in the login is taken away.
    pub fn write(self, folder: Option<&Path>, login: Option<&Fields>) -> Result<(), Failed> {
        let place = self.place(folder);
        let next = match self.keys() {
            None => login.cloned(),
            Some(keys) => {
                let mut all = load(&place)?.unwrap_or_default();
                for key in keys {
                    match login.and_then(|login| login.get(*key)) {
                        Some(value) => drop(all.insert((*key).to_owned(), value.clone())),
                        None => drop(all.shift_remove(*key)),
                    }
                }
                Some(all)
            }
        };
        match (place, next) {
            // Left with nothing it is removed, as Claude Code leaves it after signing out.
            (Place::Item(item), next) => match next.filter(|next| !next.is_empty()) {
                Some(next) => keychain::set(&item, &json::compact(&next.into())),
                None => keychain::delete(&item),
            },
            (Place::File(file), None) => match fs::remove_file(&file) {
                Err(error) if !is_missing(&error) => Err(at(&file)(error)),
                _ => Ok(()),
            },
            (Place::File(file), Some(next)) => {
                // Nothing to keep and no file yet: none is made.
                if next.is_empty() && !is_there(&file).map_err(at(&file))? {
                    return Ok(());
                }
                let folder = file.parent().unwrap_or(&file);
                fs::create_dir_all(folder).map_err(at(folder))?;
                write(&file, &json::pretty(&next.into()))
                    .map_err(|_| Failed::Known("DEFAULT_LOGIN_LOCKED"))
            }
        }
    }
}

/// Only on macOS, unless a test keeps them in files there.
fn in_keychain() -> bool {
    #[cfg(feature = "stand-ins")]
    if let Some(given) = super::stand_ins::in_keychain() {
        return given;
    }
    cfg!(target_os = "macos")
}

/// Everything there: what a login shares its place with too.
fn load(place: &Place) -> Result<Option<Fields>, Failed> {
    let text = match place {
        Place::Item(item) => match keychain::get(item)? {
            Some(text) => text.into_bytes(),
            None => return Ok(None),
        },
        Place::File(file) => {
            if !is_there(file).map_err(|_| UNREADABLE)? {
                return Ok(None);
            }
            let about = fs::symlink_metadata(file).map_err(at(file))?;
            if about.is_symlink() || about.len() > MOST_FILE {
                return Err(UNREADABLE);
            }
            fs::read(file).map_err(at(file))?
        }
    };
    // What cannot be read is not written over either.
    match json::parse(&text) {
        Ok(Value::Object(all)) => Ok(Some(all)),
        _ => Err(UNREADABLE),
    }
}
const UNREADABLE: Failed = Failed::Known("DEFAULT_LOGIN_UNREADABLE");

/// All parts of one login, in the order of `Part::of`.
pub type Login = Vec<Option<Fields>>;

pub fn read_login(provider: Provider, folder: Option<&Path>) -> Result<Login, Failed> {
    let parts = Part::of(provider).iter();
    parts.map(|part| part.read(folder)).collect()
}

/// Which account a login belongs to, when it says so.
pub fn owner(provider: Provider, login: &Login) -> Option<String> {
    let last = login.last()?.as_ref()?;
    let id = match provider {
        Provider::Codex => last.get("tokens")?.get("account_id")?,
        Provider::Claude => {
            let account = last.get("oauthAccount")?;
            let known = |key| account.get(key).filter(|id| !id.is_null());
            known("accountUuid").or_else(|| known("emailAddress"))?
        }
    };
    id.as_str().map(str::to_owned)
}

/// A Codex account is a whole workspace; its id token says which of the members signed in.
pub fn member(provider: Provider, login: &Login) -> Option<String> {
    if provider == Provider::Claude {
        return None;
    }
    let token = login.first()?.as_ref()?.get("tokens")?.get("id_token")?;
    let claims = claims_of(token.as_str()?)?;
    let account = claims.get(CODEX_CLAIMS)?;
    let known = |key| account.get(key).filter(|id: &&Value| !id.is_null());
    let id = known("chatgpt_user_id").or_else(|| known("user_id"))?;
    id.as_str().map(str::to_owned)
}

/// What OpenAI says about an account in its tokens is under this name.
pub const CODEX_CLAIMS: &str = "https://api.openai.com/auth";

/// What a token says about itself (the middle part of a JWT). Nobody has checked it.
pub fn claims_of(token: &str) -> Option<Value> {
    json::parse(&from_base64(token.split('.').nth(1)?)).ok()
}

/// Both alphabets, up to the first `=`; what belongs to neither is passed over, as Node does.
fn from_base64(text: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let (mut bits, mut count) = (0_u32, 0);
    for it in text.bytes().take_while(|it| *it != b'=') {
        let six = match it {
            b'A'..=b'Z' => it - b'A',
            b'a'..=b'z' => it - b'a' + 26,
            b'0'..=b'9' => it - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        bits = bits << 6 | u32::from(six);
        count += 6;
        if count >= 8 {
            count -= 8;
            bytes.push((bits >> count) as u8);
        }
    }
    bytes
}

/// When the access token stops working, in milliseconds: Claude's `expiresAt`, or what a Codex token
/// says about itself.
pub fn expires_at(login: &Fields) -> Option<f64> {
    if let Some(time) = login.get("expiresAt").and_then(Value::as_f64) {
        return Some(time);
    }
    let token = login.get("tokens")?.get("access_token")?.as_str()?;
    Some(claims_of(token)?.get("exp")?.as_f64()? * 1000.0)
}

/// Claude's login, from wherever Claude Code would take it.
pub fn claude_login(folder: Option<&Path>) -> Result<Option<Value>, Failed> {
    for part in Part::with_tokens(Provider::Claude) {
        let login = part.read(folder)?;
        if let Some(value) = login.and_then(|mut it| it.shift_remove(CLAUDE_LOGIN)) {
            return Ok(Some(value));
        }
    }
    Ok(None)
}

/// Refuses a switch that cannot be done with files: Codex CLI can be told to keep its login elsewhere.
pub fn check_kept_in_file(provider: Provider) -> Result<(), Failed> {
    let config = home().join(".codex").join("config.toml");
    if provider == Provider::Claude || !is_there(&config).map_err(at(&config))? {
        return Ok(());
    }
    let text = fs::read(&config).map_err(at(&config))?;
    match credentials_store(&String::from_utf8_lossy(&text)) {
        Some(store) if store != "file" => Err(Failed::Known("CODEX_KEYRING")),
        _ => Ok(()),
    }
}

/// `/^\s*cli_auth_credentials_store\s*=\s*["']([a-z]+)["']/m`
fn credentials_store(config: &str) -> Option<&str> {
    let key = "cli_auth_credentials_store";
    config.match_indices(key).find_map(|(at, _)| {
        lines(&config[..at])
            .last()?
            .chars()
            .all(is_space)
            .then_some(())?;
        let value = config[at + key.len()..].trim_start_matches(is_space);
        let value = value.strip_prefix('=')?.trim_start_matches(is_space);
        let value = value.strip_prefix(['"', '\''])?;
        let end = value.find(|it: char| !it.is_ascii_lowercase())?;
        (end > 0 && value[end..].starts_with(['"', '\''])).then(|| &value[..end])
    })
}
