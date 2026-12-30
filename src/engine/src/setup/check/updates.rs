//! Which installed programs have a newer version (SPEC 3.13), as `updates.ts` and, where a publisher
//! lists installers, `install-latest.ts`. Only version numbers are read here: an update looks again,
//! in Node.

use std::{
    collections::BTreeMap,
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use regex_lite::Regex;
use serde_json::{json, Value};

use super::{first_group, list, paths, pc, text, texts, versions, Pass};
use crate::{
    https,
    javascript::now,
    json,
    programs::Provider,
    running::Cancel,
    setup::{computer, log},
};

const LIMIT: Duration = Duration::from_secs(5);
/// Kept this long, and this long at least even when the user asks again, in milliseconds.
const KEEP: i64 = 6 * 60 * 60 * 1000;
const AGAIN: i64 = 10 * 60 * 1000;
const UNKNOWN: &str = "LATEST_UNKNOWN";
const FAILED: &str = "DOWNLOAD_FAILED";

/// The version of the newest one, or as the log says it why there is none.
type Newest = Result<String, &'static str>;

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
        let latest = versions::plain(&self.newest(item, &installed, fresh)?)?;
        versions::is_older(&installed, &latest).then(|| {
            json!({
                "id": item["id"],
                "installed": installed,
                "latest": latest,
                "ours": self.is_ours(item),
            })
        })
    }

    fn newest(&self, item: &Value, installed: &str, fresh: bool) -> Option<String> {
        let id = text(&item["id"]);
        let newest = &item["update"]["newest"];
        let major = installed.split('.').next();
        let major = major.filter(|_| newest["sameMajor"] == true);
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
        let found = match newest.get("installer") {
            Some(source) => self.installer(source, major),
            None => self.number(newest),
        };
        if let Err(why) = found {
            log::line(&format!("{id}: 새 버전 확인 실패 ({why})"));
        }
        let version = found.ok();
        let known = (version.clone(), now());
        KNOWN.lock().unwrap().insert(key, known);
        version
    }

    /// The newest installer, which counts only when an update could take it: from its publisher's own
    /// place, and with a hash.
    fn installer(&self, source: &Value, major: Option<&str>) -> Newest {
        let named = source.as_str().map(|it| &self.facts["installers"][it]);
        let source = named.unwrap_or(source);
        if let Some(file) = source["file"].as_str() {
            return self.node(file, major);
        }
        let repository = text(&source["repo"]);
        let release = self.read_json(&release_of(repository))?;
        let place = format!("https://github.com/{repository}/releases/download/");
        let tag = text(&release["tag_name"]);
        for asset in list(&release["assets"]) {
            let name = text(&asset["name"]);
            let url = text(&asset["browser_download_url"]);
            let (version, is_there) = match source["pattern"].as_str() {
                Some(pattern) => (first_group(pattern, name), url.starts_with(&place)),
                // A name that stays the same: the version is in the tag.
                None => {
                    let version = first_group(r"^v?(\d+\.\d+\.\d+)$", tag);
                    let version = version.filter(|_| source["asset"] == name);
                    (version, url == format!("{place}{tag}/{name}"))
                }
            };
            let Some(version) = version else { continue };
            let digest = text(&asset["digest"]).strip_prefix("sha256:");
            let is_whole = is_there && digest.is_some_and(is_hash);
            return if is_whole { Ok(version) } else { Err(UNKNOWN) };
        }
        Err(UNKNOWN)
    }

    /// The newest version where only its number is asked for.
    fn number(&self, newest: &Value) -> Newest {
        let (url, name) = match newest["npm"].as_str() {
            Some(package) => (
                format!("https://registry.npmjs.org/{package}/latest"),
                "version",
            ),
            None => (release_of(text(&newest["github"])), "tag_name"),
        };
        versions::plain(text(&self.read_json(&url)?[name])).ok_or(UNKNOWN)
    }

    /// The newest LTS on nodejs.org, of one major version when asked, which lists the newest first.
    /// `file` is the name of its file, with `*` for the version.
    fn node(&self, file: &str, major: Option<&str>) -> Newest {
        let index = self.read_json("https://nodejs.org/dist/index.json")?;
        let start = major.map_or("v".to_owned(), |it| format!("v{it}."));
        let mut releases = list(&index).iter().filter(|it| it["lts"].is_string());
        let version = releases
            .find_map(|it| it["version"].as_str().filter(|it| it.starts_with(&start)))
            .and_then(|it| first_group(r"^v(\d+\.\d+\.\d+)$", it))
            .ok_or(UNKNOWN)?;
        let sums = self.read(&format!(
            "https://nodejs.org/dist/v{version}/SHASUMS256.txt"
        ))?;
        let sums = String::from_utf8_lossy(&sums);
        let file = file.replace('*', &version);
        let mut lines = sums.lines().filter_map(|it| it.trim().split_once(' '));
        let sum = lines.find(|(_, name)| name.trim() == file);
        sum.filter(|(hash, _)| is_hash(hash))
            .map(|_| version)
            .ok_or(UNKNOWN)
    }

    fn read_json(&self, url: &str) -> Result<Value, &'static str> {
        json::parse(&self.read(url)?).map_err(|_| UNKNOWN)
    }

    /// Follows redirects as `install-download.ts` does: every address has to pass its host list.
    fn read(&self, url: &str) -> Result<Vec<u8>, &'static str> {
        let until = Instant::now() + LIMIT;
        let rules = &self.facts["downloads"];
        let mut url = url.to_owned();
        for _ in 0..=rules["redirects"].as_u64().unwrap_or(0) {
            if !is_allowed(&rules["hosts"], &url) {
                return Err("DOWNLOAD_BLOCKED");
            }
            let left = until.saturating_duration_since(Instant::now());
            let answer = https::ask_once(&url, left).map_err(|error| {
                let inner = error.get_ref().and_then(|it| it.downcast_ref());
                match inner {
                    Some(ureq::Error::Timeout(_)) => "TIMEOUT",
                    _ => FAILED,
                }
            })?;
            url = match (answer.status, answer.location) {
                (200..=299, _) => return Ok(answer.body),
                (300..=399, Some(location)) => led_to(&url, &location),
                _ => break,
            };
        }
        Err(FAILED)
    }

    /// Whether the program that runs is the one an install of ours put there.
    fn is_ours(&self, item: &Value) -> bool {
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

/// Paths of Windows, in any letter case.
fn is_inside(file: &str, folder: &str) -> bool {
    let plain = |path: &str| paths::join(true, &[&paths::normal(path)]);
    let rest = plain(file);
    let rest = rest.strip_prefix(plain(folder).trim_end_matches('\\'));
    rest.is_some_and(|it| it.len() > 1 && it.starts_with('\\'))
}

/// `isAllowedDownload` of `install-download.ts`. `hosts` is its list: the paths of each host, as a
/// pattern.
fn is_allowed(hosts: &Value, url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let (host, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    let path = path.split(['?', '#']).next().unwrap_or_default();
    // Node looks where such a path leads. No publisher has one, so here it is out.
    let goes_back = path.contains("..") || path.to_lowercase().contains("%2e");
    let paths = hosts[host].as_str().filter(|_| !goes_back);
    paths.is_some_and(|it| Regex::new(it).expect("a test tries them").is_match(path))
}

/// The address that a redirect from `url` names, which may be only its end.
fn led_to(url: &str, location: &str) -> String {
    let start = "https://".len();
    let page = url.split(['?', '#']).next().unwrap_or(url);
    let kept = if location.starts_with("//") {
        "https:".len()
    } else if location.starts_with('/') {
        page[start..].find('/').map_or(page.len(), |it| start + it)
    } else if location.contains("://") {
        0
    } else {
        page.rfind('/').map_or(0, |it| it + 1)
    };
    page[..kept].to_owned() + location
}

fn release_of(repository: &str) -> String {
    format!("https://api.github.com/repos/{repository}/releases/latest")
}

fn is_hash(text: &str) -> bool {
    first_group("^([0-9a-f]{64})$", text).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_of_the_list_are_asked() {
        let hosts = computer::facts()["check"]["downloads"]["hosts"].take();
        for (_, paths) in hosts.as_object().unwrap() {
            Regex::new(paths.as_str().unwrap()).unwrap();
        }
        for (url, allowed) in [
            ("https://nodejs.org/dist/index.json", true),
            ("https://registry.npmjs.org/@openai/codex/latest", true),
            (
                "https://release-assets.githubusercontent.com/a/b?c=../d#e",
                true,
            ),
            ("https://api.github.com/repos/cli/cli/releases/latest", true),
            (
                "https://api.github.com/repos/cli/cli/releases/latest/1",
                false,
            ),
            (
                "https://api.github.com/repositories/1/releases/latest",
                false,
            ),
            ("http://nodejs.org/dist/index.json", false),
            ("https://nodejs.org.example.com/dist/index.json", false),
            (
                "https://example.com/https://nodejs.org/dist/index.json",
                false,
            ),
            ("https://name@nodejs.org/dist/index.json", false),
            ("https://nodejs.org:8443/dist/index.json", false),
            ("https://nodejs.org/dist/../index.json", false),
            ("https://nodejs.org/dist/%2E%2e/index.json", false),
            ("https://nodejs.org", false),
            ("nodejs.org/dist/index.json", false),
            ("", false),
        ] {
            assert_eq!(is_allowed(&hosts, url), allowed, "{url}");
        }
    }

    #[test]
    fn a_redirect_may_name_only_the_end_of_an_address() {
        let from = "https://nodejs.org/dist/index.json?a=/b";
        for (location, to) in [
            ("https://astral.sh/uv/", "https://astral.sh/uv/"),
            ("http://nodejs.org/", "http://nodejs.org/"),
            ("//astral.sh/uv/", "https://astral.sh/uv/"),
            (
                "/dist/new?c=http://d",
                "https://nodejs.org/dist/new?c=http://d",
            ),
            ("new.json", "https://nodejs.org/dist/new.json"),
        ] {
            assert_eq!(led_to(from, location), to);
        }
        assert_eq!(led_to("https://a.example", "/b"), "https://a.example/b");
    }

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
