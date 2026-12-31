//! The newest installer of a program, with the SHA-256 that its publisher states on its own host
//! (SPEC 3.3). What has not the expected form is an error and never a guess.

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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::setup::computer;

    const INDEX: &str = "https://nodejs.org/dist/index.json";
    const SUMS: &str = "https://nodejs.org/dist/v26.13.1/SHASUMS256.txt";
    const GIT: &str = "https://api.github.com/repos/git-for-windows/git/releases/latest";
    const PLACE: &str = "https://github.com/git-for-windows/git/releases/download/v0/";

    fn hash(digit: &str) -> String {
        digit.repeat(64)
    }

    /// The newest of a source of the setup's facts, with what its publisher answers. The error is its
    /// reason, as the page knows it.
    fn newest(
        source: &str,
        major: Option<&str>,
        answers: &[(&str, String)],
    ) -> Result<Latest, String> {
        let installers = &computer::facts()["check"]["installers"];
        assert!(installers[source].is_object(), "{source}");
        let read = |url: &str| {
            let answer = answers.iter().find(|(it, _)| *it == url);
            Ok(answer.expect(url).1.clone().into_bytes())
        };
        find(installers, &source.into(), major, &read).map_err(|stop| stop.reason.to_owned())
    }

    fn node(index: &str, sums: &str) -> [(&'static str, String); 2] {
        [(INDEX, index.to_owned()), (SUMS, sums.to_owned())]
    }

    fn git(release: Value) -> [(&'static str, String); 1] {
        [(GIT, release.to_string())]
    }

    fn asset(name: &str) -> Value {
        json!({
            "name": name,
            "browser_download_url": format!("{PLACE}{name}"),
            "digest": format!("sha256:{}", hash("a")),
        })
    }

    fn is_unknown(found: Result<Latest, String>) -> bool {
        found.err().as_deref() == Some("LATEST_UNKNOWN")
    }

    const RELEASES: &str = r#"[
        { "version": "v27.0.0", "lts": false },
        { "version": "v26.13.1", "lts": "Lithium" },
        { "version": "v24.22.3", "lts": "Krypton" }
    ]"#;

    #[test]
    fn node_is_the_first_lts_of_the_list_with_its_own_line_of_the_sums() {
        let others = format!("{}  node-v26.13.1-arm64.msi", hash("0"));
        let sums = format!("{others}\n{}  node-v26.13.1-x64.msi\n", hash("a"));
        let found = newest("node-lts", None, &node(RELEASES, &sums)).unwrap();
        let url = "https://nodejs.org/dist/v26.13.1/node-v26.13.1-x64.msi";
        assert_eq!(
            (found.version.as_str(), found.url.as_str()),
            ("26.13.1", url)
        );
        assert_eq!(found.sha256, hash("a"));

        // Within a major version.
        let sums = format!("{}  node-v24.22.3-x64.msi", hash("b"));
        let place = "https://nodejs.org/dist/v24.22.3/SHASUMS256.txt";
        let answers = [(INDEX, RELEASES.to_owned()), (place, sums)];
        let found = newest("node-lts", Some("24"), &answers).unwrap();
        assert_eq!(
            (found.version.as_str(), found.sha256),
            ("24.22.3", hash("b"))
        );
        assert!(is_unknown(newest("node-lts", Some("2"), &answers)));
    }

    #[test]
    fn what_node_says_in_another_form_is_never_guessed() {
        let sums = format!("{}  node-v26.13.1-x64.msi", hash("a"));
        for index in [
            "not json",
            r#"[{ "version": "v27.0.0", "lts": false }]"#,
            r#"[{ "version": "v26.13.1-rc.1", "lts": "L" }]"#,
            r#"{ "version": "v26.13.1" }"#,
        ] {
            assert!(
                is_unknown(newest("node-lts", None, &node(index, &sums))),
                "{index}"
            );
        }
        for sums in [
            String::new(),
            format!("{}  node-v26.13.1-arm64.msi", hash("a")),
            "nothex  node-v26.13.1-x64.msi".to_owned(),
            format!("{}  node-v26.13.1-x64.msi", hash("A")),
            format!("{}a  node-v26.13.1-x64.msi", hash("a")),
        ] {
            assert!(
                is_unknown(newest("node-lts", None, &node(RELEASES, &sums))),
                "{sums}"
            );
        }
    }

    #[test]
    fn of_a_release_of_git_only_the_installer_for_this_kind_of_computer_counts() {
        let release = |name: &str| git(json!({ "assets": [asset(name)] }));
        // Read from GitHub on 2026-12-14 (#276): a second build of one version has a fourth number.
        for version in [
            "2.56.1.2", "2.56.1", "2.56.0.4", "2.55.0.5", "2.54.0", "2.47.1.2",
        ] {
            let name = format!("Git-{version}-64-bit.exe");
            let found = newest("git-for-windows", None, &release(&name)).unwrap();
            assert_eq!(found.version, version);
            assert_eq!(found.url, format!("{PLACE}{name}"));
            assert_eq!(found.sha256, hash("a"));
        }
        for name in [
            "Git-2.56.1.2-32-bit.exe",
            "Git-2.56.1.2-arm64.exe",
            "Git-2.56.1.2-64-bit.tar.bz2",
            "MinGit-2.56.1.2-64-bit.zip",
            "PortableGit-2.56.1.2-64-bit.7z.exe",
            "Git-2.56.1.2.3-64-bit.exe",
            "Git-2.56.1.0-64-bit.exe",
            "Git-2.56-64-bit.exe",
            "Git-2.57.0-rc1-64-bit.exe",
            "Git-2.56.1.windows.2-64-bit.exe",
        ] {
            assert!(
                is_unknown(newest("git-for-windows", None, &release(name))),
                "{name}"
            );
        }
    }

    #[test]
    fn an_installer_without_its_hash_or_from_elsewhere_is_never_guessed() {
        let with = |field: &str, value: Value| {
            let mut asset = asset("Git-2.56.1-64-bit.exe");
            asset[field] = value;
            json!({ "assets": [asset] })
        };
        for release in [
            json!("not a release"),
            json!({ "assets": [] }),
            with("digest", Value::Null),
            with("digest", "md5:abc".into()),
            with("digest", "sha256:abc".into()),
            with("digest", format!("sha256:{}", hash("g")).into()),
            with("browser_download_url", "https://elsewhere/x.exe".into()),
        ] {
            let found = newest("git-for-windows", None, &git(release.clone()));
            assert!(is_unknown(found), "{release}");
        }
    }

    #[test]
    fn a_name_that_stays_the_same_has_its_version_in_the_tag() {
        let catalog = computer::catalog(&mut computer::facts(), "win32");
        for id in ["design-system", "knowthings"] {
            let item = list(&catalog["items"]).iter().find(|it| it["id"] == id);
            let source = &item.unwrap()["update"]["newest"]["installer"];
            let (repository, name) = (text(&source["repo"]), text(&source["asset"]));
            let place = format!("https://github.com/{repository}/releases/download");
            let url = format!("{place}/v1.10.0/{name}");
            let digest = format!("sha256:{}", hash("a"));
            let found = |tag: &str, name: &str, url: &str, digest: Option<&str>| {
                let asset = json!({ "name": name, "browser_download_url": url, "digest": digest });
                let release = json!({ "tag_name": tag, "assets": [asset] }).to_string();
                let read = |asked: &str| {
                    assert_eq!(asked, release_of(repository));
                    Ok(release.clone().into_bytes())
                };
                find(&Value::Null, source, None, &read).map_err(|stop| stop.reason.to_owned())
            };
            let right = found("v1.10.0", name, &url, Some(&digest)).unwrap();
            assert_eq!(
                (right.version, right.url),
                ("1.10.0".to_owned(), url.clone())
            );
            assert_eq!(right.sha256, hash("a"));

            let beta = format!("{place}/v1.10.0-beta/{name}");
            let earlier = format!("{place}/v1.9.0/{name}");
            for (tag, name, url, digest) in [
                ("v1.10.0-beta", name, &beta, Some(digest.as_str())),
                ("v1.10.0", name, &earlier, Some(&digest)),
                ("v1.10.0", "Other-Setup.exe", &url, Some(&digest)),
                ("v1.10.0", name, &url, None),
            ] {
                assert!(is_unknown(found(tag, name, url, digest)), "{tag} {url}");
            }
        }
    }

    #[test]
    fn the_others_have_their_installer_by_name_too() {
        for (source, repository, right, wrong) in [
            (
                "gh",
                "cli/cli",
                "gh_2.105.0_windows_amd64.msi",
                "gh_2.105.0_windows_arm64.msi",
            ),
            (
                "gh-mac",
                "cli/cli",
                "gh_2.105.0_macOS_arm64.zip",
                "gh_2.105.0_macOS_amd64.zip",
            ),
            // The other one holds every architecture.
            (
                "paseo",
                "getpaseo/paseo",
                "Paseo-Setup-2.105.0-x64.exe",
                "Paseo-Setup-2.105.0.exe",
            ),
            (
                "paseo-mac",
                "getpaseo/paseo",
                "Paseo-2.105.0-arm64.dmg",
                "Paseo-2.105.0-x64.dmg",
            ),
        ] {
            let place = format!("https://github.com/{repository}/releases/download/v2.105.0/");
            let asset = |name: &str, digit: &str| {
                json!({
                    "name": name,
                    "browser_download_url": format!("{place}{name}"),
                    "digest": format!("sha256:{}", hash(digit)),
                })
            };
            let release = json!({ "assets": [asset(wrong, "0"), asset(right, "a")] });
            let from = release_of(repository);
            let found = newest(source, None, &[(&from, release.to_string())]).unwrap();
            assert_eq!(
                (found.version.as_str(), found.sha256),
                ("2.105.0", hash("a"))
            );
            assert_eq!(found.url, format!("{place}{right}"));
        }
    }
}
