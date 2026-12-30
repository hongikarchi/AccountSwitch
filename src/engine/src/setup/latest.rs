//! The newest installer of a program, with the SHA-256 that its publisher states on its own host
//! (SPEC 3.3), as `install-latest.ts`. What has not the expected form is an error and never a guess.

use serde_json::Value;

use super::{
    check::{first_group, list, text},
    stop::Stop,
};
use crate::json;

pub struct Latest {
    pub version: String,
    pub url: String,
    pub sha256: String,
}

/// Gets one small document of a publisher.
pub type Read<'a> = &'a dyn Fn(&str) -> Result<Vec<u8>, Stop>;

fn unknown() -> Stop {
    let message = "최신 설치 파일을 찾지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 보세요.";
    Stop::failed("LATEST_UNKNOWN", message)
}

/// `installers`: the facts that a source is the name of. `major`: to stay within this major version
/// (SPEC 3.13); only Node's list can answer that.
pub fn find(
    installers: &Value,
    source: &Value,
    major: Option<&str>,
    read: Read,
) -> Result<Latest, Stop> {
    let named = source.as_str().map(|it| &installers[it]);
    let source = named.unwrap_or(source);
    match source["file"].as_str() {
        Some(file) => of_node(file, major, read),
        None => of_github(source, read),
    }
}

pub fn release_of(repository: &str) -> String {
    format!("https://api.github.com/repos/{repository}/releases/latest")
}

/// The newest LTS on nodejs.org, which lists the newest first, and its line in SHASUMS256.txt. `file`
/// is the name of its file, with `*` for the version.
fn of_node(file: &str, major: Option<&str>, read: Read) -> Result<Latest, Stop> {
    let index = read_json("https://nodejs.org/dist/index.json", read)?;
    let start = major.map_or("v".to_owned(), |it| format!("v{it}."));
    let mut releases = list(&index).iter().filter(|it| it["lts"].is_string());
    let version = releases
        .find_map(|it| it["version"].as_str().filter(|it| it.starts_with(&start)))
        .and_then(|it| first_group(r"^v(\d+\.\d+\.\d+)$", it))
        .ok_or_else(unknown)?;
    let folder = format!("https://nodejs.org/dist/v{version}");
    let sums = read(&format!("{folder}/SHASUMS256.txt"))?;
    let sums = String::from_utf8_lossy(&sums);
    let file = file.replace('*', &version);
    let mut lines = sums.lines().filter_map(|it| it.trim().split_once(' '));
    let sum = lines.find(|(_, name)| name.trim() == file);
    let (hash, _) = sum.filter(|(hash, _)| is_hash(hash)).ok_or_else(unknown)?;
    Ok(Latest {
        url: format!("{folder}/{file}"),
        sha256: hash.to_owned(),
        version,
    })
}

/// The installer of the newest release on GitHub, by its name, with the digest that GitHub publishes.
fn of_github(source: &Value, read: Read) -> Result<Latest, Stop> {
    let repository = text(&source["repo"]);
    let release = read_json(&release_of(repository), read)?;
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
        let hash = text(&asset["digest"]).strip_prefix("sha256:");
        let hash = hash.filter(|it| is_there && is_hash(it));
        return Ok(Latest {
            sha256: hash.ok_or_else(unknown)?.to_owned(),
            url: url.to_owned(),
            version,
        });
    }
    Err(unknown())
}

fn read_json(url: &str, read: Read) -> Result<Value, Stop> {
    json::parse(&read(url)?).map_err(|_| unknown())
}

fn is_hash(text: &str) -> bool {
    first_group("^([0-9a-f]{64})$", text).is_some()
}
