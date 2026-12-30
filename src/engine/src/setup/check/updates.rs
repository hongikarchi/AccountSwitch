//! Which installed programs have a newer version (SPEC 3.13), as `updates.ts`. Only version numbers are
//! read here: an update looks again.

use std::{collections::BTreeMap, sync::Mutex, thread, time::Duration};

use serde_json::{json, Value};

use super::{list, paths, pc, text, texts, versions, Pass};
use crate::{
    javascript::now,
    json,
    programs::Provider,
    running::Cancel,
    setup::{computer, downloads, latest, log, stop::Stop},
};

const LIMIT: Duration = Duration::from_secs(5);
/// Kept this long, and this long at least even when the user asks again, in milliseconds.
const KEEP: i64 = 6 * 60 * 60 * 1000;
const AGAIN: i64 = 10 * 60 * 1000;

/// What each lookup found, if anything, and when: by the item and the major version it stays in.
static KNOWN: Mutex<BTreeMap<String, (Option<String>, i64)>> = Mutex::new(BTreeMap::new());

/// The programs that a check found installed and that have news. Never an error: a lookup that fails
/// shows nothing.
pub fn updates(report: &Value, fresh: bool) -> Value {
    if report["supported"] != true {
        return json!([]);
    }
    let platform = computer::platform();
    let mut facts = computer::facts();
    let items = computer::catalog(&mut facts, &platform)["items"].take();
    let pass = Pass::of(
        list(&items).to_vec(),
        &mut facts,
        &platform,
        &Cancel::default(),
    );
    thread::scope(|scope| {
        let updated = pass.items.iter().filter(|it| it["update"].is_object());
        let looks: Vec<_> = updated
            .map(|item| scope.spawn(|| pass.news(item, report, fresh)))
            .collect();
        let news = looks.into_iter().filter_map(|it| it.join().ok()?);
        news.collect()
    })
}

impl Pass {
    fn news(&self, item: &Value, report: &Value, fresh: bool) -> Option<Value> {
        let mut results = list(&report["results"]).iter();
        let result = results.find(|it| it["id"] == item["id"])?;
        if result["status"] != "installed" {
            return None;
        }
        let installed = versions::plain(text(&result["foundVersion"]))?;
        let latest = versions::plain(&self.known_newest(item, &installed, fresh)?)?;
        versions::is_older(&installed, &latest).then(|| {
            json!({
                "id": item["id"],
                "installed": installed,
                "latest": latest,
                "ours": self.is_ours(item),
            })
        })
    }

    fn known_newest(&self, item: &Value, installed: &str, fresh: bool) -> Option<String> {
        let id = text(&item["id"]);
        let major = major_for(&item["update"], installed);
        let key = format!("{id} {}", major.unwrap_or_default());
        let known = KNOWN.lock().unwrap().get(&key).cloned();
        if let Some((version, at)) = known {
            let keep = if fresh || version.is_none() {
                AGAIN
            } else {
                KEEP
            };
            if now() - at < keep {
                return version;
            }
        }
        let read = |url: &str| self.read(url, LIMIT, &Cancel::default());
        let found = self.newest_version(&item["update"], installed, &read);
        if let Err(why) = &found {
            log::line(&format!("{id}: 새 버전 확인 실패 ({})", why.reason));
        }
        let version = found.ok();
        let known = (version.clone(), now());
        KNOWN.lock().unwrap().insert(key, known);
        version
    }

    /// The number of the newest version, from its publisher. An installer counts only when an update
    /// could take it: from its publisher's own place, and with a hash.
    pub fn newest_version(
        &self,
        update: &Value,
        installed: &str,
        read: latest::Read,
    ) -> Result<String, Stop> {
        let newest = &update["newest"];
        if let Some(source) = newest.get("installer") {
            let major = major_for(update, installed);
            let found = latest::find(&self.facts["installers"], source, major, read)?;
            return Ok(found.version);
        }
        let (url, name) = match newest["npm"].as_str() {
            Some(package) => (
                format!("https://registry.npmjs.org/{package}/latest"),
                "version",
            ),
            None => (latest::release_of(text(&newest["github"])), "tag_name"),
        };
        let answer = json::parse(&read(&url)?).unwrap_or_default();
        versions::plain(text(&answer[name])).ok_or_else(|| {
            let message =
                "새 버전을 알아보지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 보세요.";
            Stop::failed("LATEST_UNKNOWN", message)
        })
    }

    /// One small document of a publisher.
    pub fn read(&self, url: &str, limit: Duration, cancel: &Cancel) -> Result<Vec<u8>, Stop> {
        downloads::read(&self.facts["downloads"], url, limit, cancel)
    }

    /// Whether the program that runs is the one an install of ours put there.
    pub fn is_ours(&self, item: &Value) -> bool {
        let (update, spec) = (&item["update"], &item["check"]);
        let other = update["unlessVariable"].as_str();
        if other.is_some_and(|it| pc::variable(it).is_some()) {
            return false;
        }
        let file = match text(&spec["kind"]) {
            // Such a check only looks at the places that the catalog names.
            "file" => {
                let mut files = texts(&spec["orPaths"]).chain([text(&spec["path"])]);
                return files.any(|file| pc::exists(&self.path(file)));
            }
            "cli" => {
                let mut providers = Provider::ALL.into_iter();
                let provider = providers.find(|it| spec["provider"] == it.id());
                provider.and_then(pc::program)
            }
            _ => {
                let program = text(&spec["commands"][0]["program"]);
                let program = self.find(program, &spec["knownFolders"], None);
                program.map(|it| it.file)
            }
        };
        let mut folders = texts(&update["folders"]).map(|folder| self.path(folder));
        file.is_some_and(|file| folders.any(|folder| is_inside(&file, &folder)))
    }
}

/// The major version that an update stays in, when its item says so.
fn major_for<'a>(update: &Value, installed: &'a str) -> Option<&'a str> {
    let major = installed.split('.').next();
    major.filter(|_| update["newest"]["sameMajor"] == true)
}

/// Paths of Windows, in any letter case.
fn is_inside(file: &str, folder: &str) -> bool {
    let plain = |path: &str| paths::join(true, &[&paths::normal(path)]);
    let rest = plain(file);
    let rest = rest.strip_prefix(plain(folder).trim_end_matches('\\'));
    rest.is_some_and(|it| it.len() > 1 && it.starts_with('\\'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_holds_what_is_under_it_and_not_its_namesake() {
        let git = "C:\\Program Files\\Git";
        for (file, folder, inside) in [
            ("c:\\program files\\GIT\\cmd\\git.exe", git, true),
            (
                "C:/Program Files/Git/git.exe",
                "C:\\Program Files\\Git\\",
                true,
            ),
            ("C:\\Program Files\\GitHub CLI\\gh.exe", git, false),
            ("C:\\Program Files\\Git\\..\\gh.exe", git, false),
            ("C:\\Program Files\\Git", git, false),
            ("D:\\Git\\git.exe", "C:\\Git", false),
            ("C:\\git.exe", "C:\\", true),
        ] {
            assert_eq!(is_inside(file, folder), inside, "{file} {folder}");
        }
    }
}
