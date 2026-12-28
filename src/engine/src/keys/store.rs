//! The file `secrets.json` of the data folder (SPEC 8.2): names in plain JSON, each value sealed.
//! Nothing here answers, logs or writes a value; at most the last characters of a long key are
//! shown.

use std::{
    collections::HashMap,
    fs, io, mem,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Map, Value};
use zeroize::Zeroizing;

use super::{
    entry::{cloudflare_token, is_name, Entry, Kind, Known, Sent, KNOWN},
    seal::{new_key, open, seal, Keeper, Key},
};
use crate::{access::Refused, json, routes::conflict, whole_file::write_whole};

const LOCKED: &str = "SECRET_STORE_LOCKED";
const UNREADABLE: &str = "SECRET_STORE_UNREADABLE";
const UNAVAILABLE: &str = "SECRET_STORE_UNAVAILABLE";
/// From this length on, the last four characters of a key are shown.
const HINT_FROM: usize = 12;

pub struct Store {
    folder: PathBuf,
    /// `None` on a system that has no store.
    keeper: Option<Keeper>,
    last_key: Mutex<LastKey>,
    /// Held while the file is changed.
    writing: Mutex<()>,
}

/// The key that the system gave last, and what the file says of it.
#[derive(Default)]
struct LastKey {
    key: Option<(Value, Key)>,
    /// Counts the new keys, so that an answer from before one never takes its place.
    renewed: u32,
}

impl Store {
    pub fn new(folder: PathBuf, keeper: Option<Keeper>) -> Self {
        Self {
            folder,
            keeper,
            last_key: Mutex::default(),
            writing: Mutex::default(),
        }
    }

    /// The rows of the tab.
    pub fn list(&self) -> Value {
        let Some(keeper) = self.keeper else {
            return json!({ "supported": false, "entries": rows(&[], &HashMap::new()) });
        };
        let mut list = Map::from_iter([("supported".to_owned(), true.into())]);
        let data = self.read().unwrap_or_else(|(_, code)| {
            list.insert("error".into(), code.into());
            nothing()
        });
        let mut hints = HashMap::new();
        if let Err((_, code)) = self.find_hints(keeper, &data, &mut hints) {
            list.insert("error".into(), code.into());
        }
        list.insert("entries".into(), rows(entries(&data), &hints));
        list.into()
    }

    /// Those found before a value that does not open stay.
    fn find_hints<'a>(
        &self,
        keeper: Keeper,
        data: &'a Map<String, Value>,
        hints: &mut HashMap<&'a str, String>,
    ) -> Result<(), Refused> {
        let keys = entries(data).iter().filter(|it| it["kind"] == "key");
        let mut key = None;
        for entry in keys {
            let key = match &key {
                Some(key) => key,
                None => key.insert(self.key_of(keeper, &data["key"])?),
            };
            let name = name_of(entry);
            let sealed = entry["fields"]["value"].as_str().unwrap_or_default();
            let value = open(key, name, "value", sealed).ok_or(conflict(LOCKED))?;
            let text = Zeroizing::new(String::from_utf8_lossy(&value).into_owned());
            let text: Zeroizing<Vec<u16>> = Zeroizing::new(text.encode_utf16().collect());
            if text.len() >= HINT_FROM {
                let last = &text[text.len() - 4..];
                hints.insert(name, String::from_utf16_lossy(last));
            }
        }
        Ok(())
    }

    /// Makes or replaces one whole entry.
    pub fn save(&self, sent: &Sent) -> Result<Value, Refused> {
        let _writing = self.writing.lock();
        let keeper = self.keeper.ok_or(conflict(UNAVAILABLE))?;
        let entry = sent.entry()?;
        let mut data = self.read()?;
        let key = if entries(&data).is_empty() {
            let (key, kept) = self.renewed_key(keeper, &data)?;
            data.insert("key".into(), kept);
            key
        } else {
            self.key_of(keeper, &data["key"])?
        };
        let stored = stored(&entry, &key);
        let entries = entries_in(&mut data);
        entries.retain(|it| name_of(it) != entry.name);
        entries.push(stored);
        self.write(data)?;
        Ok(self.list())
    }

    /// Needs no key: a store that cannot be opened can still be emptied.
    pub fn remove(&self, name: &str) -> Result<Value, Refused> {
        let _writing = self.writing.lock();
        if self.keeper.is_none() {
            return Err(conflict(UNAVAILABLE));
        }
        if !is_name(name) {
            return Err(conflict("SECRET_NAME_INVALID"));
        }
        let mut data = self.read()?;
        let entries = entries_in(&mut data);
        let before = entries.len();
        entries.retain(|it| name_of(it) != name);
        if entries.len() == before {
            return Err(conflict("SECRET_NOT_FOUND"));
        }
        self.write(data)?;
        Ok(self.list())
    }

    /// Waits for a change that is being written, and lets none begin after it: the engine ends.
    pub fn end(&self) {
        mem::forget(self.writing.lock());
    }

    fn read(&self) -> Result<Map<String, Value>, Refused> {
        match fs::read(self.folder.join("secrets.json")) {
            Ok(bytes) => store_in(&bytes).ok_or(conflict(UNREADABLE)),
            Err(error) if is_missing(&error) => Ok(nothing()),
            Err(_) => Err(conflict(UNREADABLE)),
        }
    }

    fn write(&self, data: Map<String, Value>) -> Result<(), Refused> {
        fs::create_dir_all(&self.folder).map_err(|error| {
            eprintln!("The data folder: {error}");
            (500, "INTERNAL_ERROR")
        })?;
        let text = json::pretty(&data.into()) + "\n";
        write_whole(&self.folder.join("secrets.json"), &text).map_err(|_| conflict(UNREADABLE))
    }

    /// The key of which the file says this. Nobody waits for another one's question: `security` of
    /// macOS can take as long as its window is open.
    fn key_of(&self, keeper: Keeper, kept: &Value) -> Result<Key, Refused> {
        let renewed = {
            let last = self.last_key();
            if let Some((_, key)) = last.key.as_ref().filter(|(of, _)| of == kept) {
                return Ok(key.clone());
            }
            last.renewed
        };
        let key = keeper.key_of(kept).ok_or(conflict(LOCKED))?;
        let mut last = self.last_key();
        if last.renewed == renewed {
            last.key = Some((kept.clone(), key.clone()));
        }
        Ok(key)
    }

    /// A new key for a store with nothing in it, and what its file has to say of it.
    fn renewed_key(
        &self,
        keeper: Keeper,
        data: &Map<String, Value>,
    ) -> Result<(Key, Value), Refused> {
        self.last_key().key = None;
        let key = new_key();
        let before = data.get("key").unwrap_or(&Value::Null);
        let kept = keeper.keep(&key, before);
        let mut last = self.last_key();
        last.renewed += 1;
        last.key = kept.clone().map(|kept| (kept, key.clone()));
        Ok((key, kept.ok_or(conflict(UNAVAILABLE))?))
    }

    fn last_key(&self) -> MutexGuard<'_, LastKey> {
        self.last_key.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whether there is no such file, as Node means it. Rust says the same of a network folder that is
/// away for a moment: taken for an empty store, it would be written over when it is back.
fn is_missing(error: &io::Error) -> bool {
    const ERROR_BAD_NETPATH: i32 = 53;
    const ERROR_BAD_NET_NAME: i32 = 67;
    let away = [ERROR_BAD_NETPATH, ERROR_BAD_NET_NAME].map(Some);
    let away = cfg!(windows) && away.contains(&error.raw_os_error());
    error.kind() == io::ErrorKind::NotFound && !away
}

/// What a store is before its first entry.
fn nothing() -> Map<String, Value> {
    let fields = [("version", 1.into()), ("entries", json!([]))];
    fields
        .map(|(name, value)| (name.into(), value))
        .into_iter()
        .collect()
}

/// The entries of what `read` gave.
fn entries(data: &Map<String, Value>) -> &[Value] {
    data["entries"].as_array().map_or(&[], Vec::as_slice)
}

fn entries_in(data: &mut Map<String, Value>) -> &mut Vec<Value> {
    let entries = data["entries"].as_array_mut();
    entries.expect("`read` gives no other")
}

fn name_of(entry: &Value) -> &str {
    entry["name"].as_str().unwrap_or_default()
}

/// The store in a file, or `None` when it is not one that this version writes.
fn store_in(bytes: &[u8]) -> Option<Map<String, Value>> {
    let file = json::parse(bytes).ok()?;
    let entries = file["entries"].as_array()?;
    let is_entry = |entry: &Value| {
        let kind = entry["kind"].as_str().and_then(Kind::of);
        let whole = |kind: Kind| {
            let mut fields = kind.fields().iter();
            fields.all(|field| entry["fields"][field].is_string())
        };
        is_name(name_of(entry)) && kind.is_some_and(whole)
    };
    if file["version"].as_f64() != Some(1.0) || !entries.iter().all(is_entry) {
        return None;
    }
    let mut store = Map::from_iter([("version".to_owned(), 1.into())]);
    if let Some(key) = file.get("key") {
        let named = match key["protection"].as_str()? {
            "dpapi-user" => &key["sealed"],
            "macos-keychain" => &key["account"],
            _ => return None,
        };
        named.as_str()?;
        store.insert("key".into(), key.clone());
    } else if !entries.is_empty() {
        // Without their key they could never be read again, and a new key would hide that.
        return None;
    }
    store.insert("entries".into(), file["entries"].clone());
    Some(store)
}

/// How an entry is in the file.
fn stored(entry: &Entry, key: &Key) -> Value {
    let mut stored = json!({ "name": entry.name, "kind": entry.kind.id() });
    if let Some(description) = entry.description {
        stored["description"] = description.into();
    }
    if let Some(site) = &entry.site {
        stored["site"] = site.as_str().into();
    }
    if entry.kind == Kind::Login {
        // Never read here. Readers shipped before #151 refuse a login without it.
        stored["agentUse"] = true.into();
    }
    stored["updatedAt"] = iso(SystemTime::now()).into();
    let sealed = entry.values.iter().map(|(field, value)| {
        let sealed = seal(key, entry.name, field, value);
        ((*field).to_owned(), sealed.into())
    });
    stored["fields"] = Value::Object(sealed.collect());
    stored
}

/// The known entries in their order, then the user's own by name.
fn rows(entries: &[Value], hints: &HashMap<&str, String>) -> Value {
    let by_name: HashMap<_, _> = entries.iter().map(|it| (name_of(it), it)).collect();
    let row = |name: &str, known: Option<&Known>, shipped: bool| {
        let entry = by_name.get(name);
        let of_entry = |field: &str| entry?.get(field).filter(|it| !it.is_null()).cloned();
        let description = match known {
            Some(known) => known.description.into(),
            None => of_entry("description").unwrap_or_else(|| "".into()),
        };
        let title = match known {
            Some(known) => known.title.as_ref().into(),
            None if description == "" => name.into(),
            None => description.clone(),
        };
        let kind = known.map(|it| it.kind.id().into());
        let site = of_entry("site").or_else(|| Some(known?.site?.into()));
        let fields = [
            ("name", Some(name.into())),
            ("kind", kind.or_else(|| of_entry("kind"))),
            ("known", Some(shipped.into())),
            ("title", Some(title)),
            ("description", Some(description)),
            ("url", known.map(|it| it.url.into())),
            ("site", site.filter(|it| it != "")),
            ("stored", Some(entry.is_some().into())),
            ("hint", hints.get(name).map(|it| it.as_str().into())),
            (
                "updatedAt",
                entry.and_then(|it| it.get("updatedAt").cloned()),
            ),
        ];
        let there = fields.into_iter();
        let there = there.filter_map(|(field, value)| Some((field.to_owned(), value?)));
        Value::Object(there.collect())
    };
    let known = KNOWN.iter().map(|it| row(it.name, Some(it), true));
    let own = entries.iter().map(name_of);
    let mut own: Vec<_> = own
        .filter(|name| KNOWN.iter().all(|it| it.name != *name))
        .collect();
    own.sort_unstable();
    let own = own.into_iter();
    let own = own.map(|name| row(name, cloudflare_token(name).as_ref(), false));
    known.chain(own).collect()
}

/// As `toISOString` of JavaScript.
fn iso(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO);
    let (seconds, thousandths) = (since.as_secs(), since.subsec_millis());
    let (hour, minute, second) = (seconds / 3600 % 24, seconds / 60 % 60, seconds % 60);
    // Howard Hinnant's `civil_from_days`: years that begin in March, in rounds of 400.
    let days = seconds / 86_400 + 719_468;
    let (round, day) = (days / 146_097, days % 146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = round * 400 + year + u64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{thousandths:03}Z")
}

#[cfg(test)]
mod tests {
    use std::{env, process, sync::Arc, thread};

    use super::*;

    fn store(name: &str, keeper: Option<Keeper>) -> Store {
        let name = format!("accountswitch-keys-{name}-{}", process::id());
        Store::new(env::temp_dir().join(name), keeper)
    }

    fn code(answer: Result<Value, Refused>) -> Refused {
        answer.expect_err("it is refused")
    }

    #[test]
    fn a_system_without_a_store_says_so_and_writes_nothing() {
        let store = store("none", None);
        let list = store.list();
        assert_eq!(list["supported"], false);
        assert!(list.get("error").is_none());
        assert_eq!(list["entries"].as_array().unwrap().len(), KNOWN.len());
        // Said before the name is looked at.
        let input = json!({ "name": "no name", "kind": "key", "value": "made up" });
        let saved = store.save(&Sent::of(&input).unwrap());
        assert_eq!(code(saved), (409, UNAVAILABLE));
        assert_eq!(code(store.remove("no name")), (409, UNAVAILABLE));
        assert!(!store.folder.exists());
    }

    #[test]
    fn after_the_end_nothing_is_written_and_the_rows_are_still_there() {
        // Any keeper: the key is not needed to list a login or to remove it.
        let store = Arc::new(store("end", Some(Keeper::Keychain)));
        let text = r#"{"version":1,"key":{"protection":"macos-keychain","account":"x"},"entries":[
            {"name":"MY_LOGIN","kind":"login","fields":{"id":"x","password":"x"}}]}"#;
        let file = store.folder.join("secrets.json");
        fs::create_dir(&store.folder).unwrap();
        fs::write(&file, text).unwrap();
        let list = store.list();
        assert_eq!(list["entries"][5]["name"], "MY_LOGIN");
        store.end();
        // It waits for good, as nobody is answered any more: the process ends meanwhile.
        let waiting = Arc::clone(&store);
        let waiting = thread::spawn(move || waiting.remove("MY_LOGIN"));
        thread::sleep(Duration::from_millis(200));
        assert!(!waiting.is_finished());
        assert_eq!(store.list(), list);
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        fs::remove_dir_all(&store.folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_network_folder_that_is_away_is_no_empty_store() {
        for (code, missing) in [(2, true), (3, true), (15, true), (53, false), (67, false)] {
            let error = io::Error::from_raw_os_error(code);
            assert_eq!(is_missing(&error), missing, "{error}");
        }
    }

    #[test]
    fn a_time_is_written_as_javascript_writes_it() {
        for (milliseconds, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_399_999, "2000-02-28T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_709_251_199_050, "2024-02-29T23:59:59.050Z"),
            (1_798_675_200_000, "2026-12-31T00:00:00.000Z"),
            (4_107_542_400_000, "2100-03-01T00:00:00.000Z"),
        ] {
            let time = UNIX_EPOCH + Duration::from_millis(milliseconds);
            assert_eq!(iso(time), text);
        }
    }
}
