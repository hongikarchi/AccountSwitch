//! The list of accounts, `profiles.json`. It holds no login: those are in the folders beside it, which
//! belong to the CLIs.

use std::{
    fs,
    path::{Component, Path, PathBuf},
};

use serde_json::{json, Map, Value};

use super::{at, fields, write, Failed};
use crate::{
    javascript::{characters, length, trim},
    json,
    programs::Provider,
    whole_file::is_there,
};

/// The account that was there before the app: the CLI's own login.
pub const DEFAULT: &str = "default";
const MOST_PROFILES: usize = 30;
const MOST_LABEL: usize = 80;
const MOST_FILE: u64 = 64 * 1024;
const NOT_FOUND: Failed = Failed::Known("PROFILE_NOT_FOUND");
const INVALID: Failed = Failed::Known("INVALID_INPUT");
const PATH_INVALID: Failed = Failed::Known("PROFILE_PATH_INVALID");

pub struct Profiles {
    /// The folder `profiles` as it is reached without a link.
    pub root: PathBuf,
    /// What the file holds, in the order in which it came to be, as the Node engine writes it.
    data: Map<String, Value>,
}

impl Profiles {
    pub fn open(root: &Path) -> Result<Self, Failed> {
        fs::create_dir_all(root).map_err(at(root))?;
        if is_link(root)? {
            return Err(PATH_INVALID);
        }
        let root = real_path(root)?;
        let file = root.join("profiles.json");
        if !is_there(&file).map_err(at(&file))? {
            let data = json!({
                // 1: `active` was only a choice inside the app. 2: it is the login in use.
                "version": 2,
                "profiles": [],
                "active": { "claude-cli": DEFAULT, "codex-cli": DEFAULT },
            });
            let data = data.as_object().cloned().unwrap_or_default();
            return Ok(Self { root, data });
        }
        if is_link(&file)? || fs::metadata(&file).map_err(at(&file))?.len() > MOST_FILE {
            return Err(PATH_INVALID);
        }
        let text = fs::read(&file).map_err(at(&file))?;
        let data = json::parse(&text).ok().and_then(|it| checked(&it));
        let data = data.ok_or_else(|| {
            Failed::Other(format!("{}: not the list of accounts", file.display()))
        })?;
        let mut profiles = Self { root, data };
        let rows = profiles.rows();
        let is_twice =
            |(at, row): (usize, &Value)| rows[..at].iter().any(|it| it["id"] == row["id"]);
        if rows.iter().enumerate().any(is_twice) {
            return Err(Failed::Known("INVALID_PROFILE_DATA"));
        }
        for provider in Provider::ALL {
            let active = profiles.selected(provider);
            if active != DEFAULT && profiles.row(provider, active).is_none() {
                return Err(NOT_FOUND);
            }
        }
        if profiles.data["version"] == 1 {
            // A choice of version 1 never changed the login in use, which is still the CLI's own.
            let mut data = profiles.data.clone();
            data["version"] = 2.into();
            data["active"] = json!({ "claude-cli": DEFAULT, "codex-cli": DEFAULT });
            data.shift_remove("pending");
            profiles.save(data)?;
        }
        Ok(profiles)
    }

    /// As the page and the file have it.
    pub fn list(&self) -> Value {
        self.data.clone().into()
    }

    fn rows(&self) -> &[Value] {
        self.data["profiles"].as_array().map_or(&[], Vec::as_slice)
    }

    fn row(&self, provider: Provider, id: &str) -> Option<&Value> {
        let own = |row: &&Value| row["provider"] == provider.id() && row["id"] == id;
        self.rows().iter().find(own)
    }

    /// The accounts of a service: the CLI's own login unless it was removed, then the added ones.
    pub fn ids(&self, provider: Provider) -> Vec<String> {
        let added = self.rows().iter();
        let added = added.filter(|row| row["provider"] == provider.id());
        let default = self.has_default(provider).then_some(DEFAULT);
        default
            .into_iter()
            .chain(added.filter_map(|row| row["id"].as_str()))
            .map(str::to_owned)
            .collect()
    }

    /// What the user calls it, if anything.
    pub fn label(&self, provider: Provider, id: &str) -> Option<&str> {
        let added = self.rows().iter().find(|row| row["id"] == id);
        let label = added.map(|row| &row["label"]);
        let label = label.or_else(|| self.data.get("defaultLabels")?.get(provider.id()));
        label?.as_str()
    }

    /// Whether the CLI's own login is in the list: the user can remove it.
    pub fn has_default(&self, provider: Provider) -> bool {
        let removed = self.data.get("removedDefaults");
        removed.and_then(|it| it.get(provider.id())).is_none()
    }

    pub fn check(&self, provider: Provider, id: &str) -> Result<(), Failed> {
        let there = match id {
            DEFAULT => self.has_default(provider),
            _ => self.row(provider, id).is_some(),
        };
        there.then_some(()).ok_or(NOT_FOUND)
    }

    pub fn selected(&self, provider: Provider) -> &str {
        self.data["active"][provider.id()]
            .as_str()
            .unwrap_or(DEFAULT)
    }

    pub fn choose(&mut self, provider: Provider, id: &str) -> Result<(), Failed> {
        let mut data = self.data.clone();
        data["active"][provider.id()] = id.into();
        self.save(data)
    }

    pub fn add(&mut self, provider: Provider, label: &str) -> Result<Value, Failed> {
        if self.rows().len() >= MOST_PROFILES {
            return Err(Failed::Known("PROFILE_LIMIT"));
        }
        let label = checked_label(label).ok_or(INVALID)?;
        let id = new_id();
        let folder = self.root.join(&id);
        fs::create_dir(&folder).map_err(at(&folder))?;
        let row = json!({ "id": id, "provider": provider.id(), "label": label });
        let mut data = self.data.clone();
        if let Some(rows) = data["profiles"].as_array_mut() {
            rows.push(row.clone());
        }
        self.save(data)?;
        Ok(row)
    }

    /// Puts the accounts of a service into this order: every one of them, once.
    pub fn reorder(&mut self, provider: Provider, ids: &[&str]) -> Result<(), Failed> {
        let own = self.ids(provider);
        let once =
            |(at, id): (usize, &&str)| !ids[..at].contains(id) && own.iter().any(|it| it == id);
        if ids.len() != own.len() || !ids.iter().enumerate().all(once) {
            return Err(INVALID);
        }
        let mut data = self.data.clone();
        of_services(&mut data, "order").insert(provider.id().to_owned(), ids.into());
        self.save(data)
    }

    /// An empty name gives the CLI's own login its usual one back.
    pub fn rename(&mut self, provider: Provider, id: &str, label: &str) -> Result<(), Failed> {
        let label = trim(label);
        if length(label) > MOST_LABEL {
            return Err(INVALID);
        }
        self.check(provider, id)?;
        let mut data = self.data.clone();
        if id == DEFAULT {
            let labels = of_services(&mut data, "defaultLabels");
            if label.is_empty() {
                labels.shift_remove(provider.id());
            } else {
                labels.insert(provider.id().to_owned(), label.into());
            }
        } else {
            if label.is_empty() {
                return Err(INVALID);
            }
            let rows = data["profiles"].as_array_mut().into_iter().flatten();
            for row in rows.filter(|row| row["id"] == id) {
                row["label"] = label.into();
            }
        }
        self.save(data)
    }

    /// Removes an account that is not in use, with its folder. That of the CLI's own login too: it holds
    /// the login from before the app, which the caller knows to be signed out.
    pub fn remove(&mut self, provider: Provider, id: &str) -> Result<(), Failed> {
        self.check(provider, id)?;
        if self.selected(provider) == id {
            return Err(Failed::Known("PROFILE_ACTIVE"));
        }
        let folder = self.folder(provider, id)?;
        if holds_link(&folder)? {
            return Err(PATH_INVALID);
        }
        fs::remove_dir_all(&folder).map_err(|_| Failed::Known("PROFILE_CLEANUP_FAILED"))?;
        let mut data = self.data.clone();
        if id == DEFAULT {
            of_services(&mut data, "removedDefaults").insert(provider.id().to_owned(), true.into());
            of_services(&mut data, "defaultLabels").shift_remove(provider.id());
        } else if let Some(rows) = data["profiles"].as_array_mut() {
            rows.retain(|row| row["id"] != id);
        }
        let order = data
            .get_mut("order")
            .and_then(|it| it.get_mut(provider.id()));
        if let Some(order) = order.and_then(Value::as_array_mut) {
            order.retain(|it| it != id);
        }
        self.save(data)
    }

    /// Where the login of an account is now: `None` for the one in use, else its own folder. That of the
    /// CLI's own login rests there while another account is in use.
    pub fn directory(&self, provider: Provider, id: &str) -> Result<Option<PathBuf>, Failed> {
        self.check(provider, id)?;
        if self.selected(provider) == id {
            return Ok(None);
        }
        self.folder(provider, id).map(Some)
    }

    /// The folder of an account, in use or not.
    pub fn folder(&self, provider: Provider, id: &str) -> Result<PathBuf, Failed> {
        self.check(provider, id)?;
        let folder = self.root.join(match id {
            DEFAULT => format!("default-{}", provider.id()),
            _ => id.to_owned(),
        });
        if !folder.exists() {
            fs::create_dir(&folder).map_err(at(&folder))?;
        }
        let same = |one: &Path, other: &Path| {
            let [one, other] = [one, other].map(|it| it.to_string_lossy().to_lowercase());
            one == other
        };
        if is_link(&folder)? || !same(&real_path(&folder)?, &folder) {
            return Err(PATH_INVALID);
        }
        Ok(folder)
    }

    /// The list is as it was when it cannot be saved.
    fn save(&mut self, data: Map<String, Value>) -> Result<(), Failed> {
        let file = self.root.join("profiles.json");
        let data = Value::Object(data);
        write(&file, &json::compact(&data)).map_err(at(&file))?;
        if let Value::Object(data) = data {
            self.data = data;
        }
        Ok(())
    }
}

/// An object in the list that has a value for each service. One that is not there yet is made.
fn of_services<'a>(data: &'a mut Map<String, Value>, name: &str) -> &'a mut Map<String, Value> {
    let part = data.entry(name).or_insert_with(|| json!({}));
    if !part.is_object() {
        *part = json!({});
    }
    part.as_object_mut().expect("made one above")
}

/// The list as it may be, its fields in the usual order, or `None`: a file of something else is not
/// written over.
fn checked(value: &Value) -> Option<Map<String, Value>> {
    let more = ["pending", "defaultLabels", "removedDefaults", "order"];
    let given = fields(value, &["version", "profiles", "active"], &more)?;
    let version = [1, 2]
        .into_iter()
        .find(|it| given["version"].as_f64() == Some(f64::from(*it)))?;
    let profiles = given["profiles"].as_array()?;
    let profiles = (profiles.len() <= MOST_PROFILES).then_some(profiles)?;
    let profiles: Option<Vec<_>> = profiles.iter().map(checked_row).collect();
    let is_text = |it: &Value| it.is_string().then(|| it.clone());
    let mut data = Map::new();
    data.insert("version".to_owned(), version.into());
    data.insert("profiles".to_owned(), profiles?.into());
    data.insert(
        "active".to_owned(),
        of_each(&given["active"], true, is_text)?,
    );
    for name in more {
        let Some(value) = given.get(name) else {
            continue;
        };
        let value = match name {
            "pending" => of_each(value, true, |it| match it {
                Value::Null => Some(Value::Null),
                _ => is_text(it),
            }),
            "defaultLabels" => {
                of_each(value, false, |it| Some(checked_label(it.as_str()?)?.into()))
            }
            "removedDefaults" => of_each(value, false, |it| (*it == true).then(|| it.clone())),
            _ => of_each(value, false, |it| {
                let ids = it.as_array().filter(|ids| ids.len() <= MOST_PROFILES + 1)?;
                ids.iter().all(Value::is_string).then(|| it.clone())
            }),
        };
        data.insert(name.to_owned(), value?);
    }
    Some(data)
}

fn checked_row(row: &Value) -> Option<Value> {
    let row = fields(row, &["id", "provider", "label"], &[])?;
    let id = row["id"].as_str().filter(|id| is_id(id))?;
    let provider = Provider::ALL
        .into_iter()
        .find(|it| row["provider"] == it.id())?;
    let label = checked_label(row["label"].as_str()?)?;
    Some(json!({ "id": id, "provider": provider.id(), "label": label }))
}

fn checked_label(label: &str) -> Option<&str> {
    let label = trim(label);
    (1..=MOST_LABEL)
        .contains(&characters(label))
        .then_some(label)
}

fn of_each(value: &Value, both: bool, check: impl Fn(&Value) -> Option<Value>) -> Option<Value> {
    let names = Provider::ALL.map(Provider::id);
    let (required, optional): (&[_], &[_]) = if both { (&names, &[]) } else { (&[], &names) };
    let given = fields(value, required, optional)?;
    let mut data = Map::new();
    for name in names {
        if let Some(value) = given.get(name) {
            data.insert(name.to_owned(), check(value)?);
        }
    }
    Some(data.into())
}

/// The id of an account is the name of its folder, so nothing else may be in its place.
pub fn is_id(text: &str) -> bool {
    let parts: Vec<_> = text.split('-').collect();
    let lengths = parts.iter().map(|it| it.len());
    let of_digits =
        lengths.eq([8, 4, 4, 4, 12]) && parts.concat().bytes().all(|it| it.is_ascii_hexdigit());
    let version = of_digits && parts[2].starts_with(|it| ('1'..='8').contains(&it));
    let variant = of_digits && parts[3].starts_with(['8', '9', 'a', 'b', 'A', 'B']);
    let all = |digit: char| of_digits && parts.concat().chars().all(|it| it == digit);
    (version && variant) || all('0') || all('f')
}

/// A random UUID (version 4).
pub fn new_id() -> String {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).expect("random numbers of the system");
    random[6] = random[6] & 0x0f | 0x40;
    random[8] = random[8] & 0x3f | 0x80;
    let digits = random.map(|it| format!("{it:02x}")).concat();
    let parts = [0..8, 8..12, 12..16, 16..20, 20..32].map(|it| &digits[it]);
    parts.join("-")
}

fn is_link(path: &Path) -> Result<bool, Failed> {
    let about = fs::symlink_metadata(path).map_err(at(path))?;
    Ok(about.is_symlink())
}

fn holds_link(folder: &Path) -> Result<bool, Failed> {
    for entry in fs::read_dir(folder).map_err(at(folder))? {
        let path = entry.map_err(at(folder))?.path();
        if is_link(&path)? || (path.is_dir() && holds_link(&path)?) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The path with no link in it, and otherwise written as it was given: Claude Code finds its login in
/// the macOS keychain by these letters, and `fs::canonicalize` would change them.
fn real_path(path: &Path) -> Result<PathBuf, Failed> {
    const MOST_LINKS: usize = 40;
    let whole = std::path::absolute(path).map_err(at(path))?;
    let mut left: Vec<PathBuf> = names_of(&whole);
    let mut real = PathBuf::new();
    let mut links = 0;
    while let Some(name) = left.pop() {
        match name.components().next() {
            Some(Component::CurDir) | None => continue,
            Some(Component::ParentDir) => {
                real.pop();
                continue;
            }
            Some(Component::Prefix(_)) => {
                real.push(name);
                continue;
            }
            Some(Component::RootDir | Component::Normal(_)) => real.push(name),
        }
        if is_link(&real)? {
            links += 1;
            if links > MOST_LINKS {
                return Err(Failed::Other(format!("{}: too many links", path.display())));
            }
            let target = fs::read_link(&real).map_err(at(&real))?;
            real.pop();
            left.extend(names_of(&target));
        }
    }
    Ok(real)
}

/// The last first.
fn names_of(path: &Path) -> Vec<PathBuf> {
    let names = path.components().rev();
    names.map(|it| PathBuf::from(it.as_os_str())).collect()
}
