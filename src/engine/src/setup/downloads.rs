//! Everything that the setup downloads itself, only from the hosts of SPEC 3.3, checked at every
//! redirect. `rules` are the `downloads` of the facts.

use std::{
    io::{self, BufWriter, ErrorKind, Write},
    sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender},
    thread,
    time::{Duration, Instant},
};

use regex_lite::Regex;
use serde_json::Value;
use url::Url;

use super::stop::Stop;
use crate::{
    https::save_once,
    running::{Cancel, LOOK_AGAIN},
};

const MOST_OF_TEXT: usize = 8 * 1024 * 1024;
/// How much is handed on at once.
const PART: usize = 256 * 1024;

pub fn failed() -> Stop {
    let message = "내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 보세요.";
    Stop::failed("DOWNLOAD_FAILED", message)
}

fn blocked() -> Stop {
    let message = "허용되지 않은 주소로 연결되어서 내려받지 않았습니다.";
    Stop::failed("DOWNLOAD_BLOCKED", message)
}

/// Is handed what comes, part by part. An error ends the download.
pub type Take<'a> = &'a mut dyn FnMut(&[u8]) -> Result<(), Stop>;

/// A small file, into memory: an install script, or what a publisher says of a release.
pub fn read(rules: &Value, url: &str, limit: Duration, cancel: &Cancel) -> Result<Vec<u8>, Stop> {
    let mut bytes = Vec::new();
    open(rules, url, limit, cancel, &mut |part| {
        bytes.extend_from_slice(part);
        match bytes.len() > MOST_OF_TEXT {
            true => Err(failed()),
            false => Ok(()),
        }
    })?;
    Ok(bytes)
}

/// The file name in an address, for the saved file; nothing that could leave the folder. Not decoded:
/// `%` is not among its characters, so a separator written with it is refused.
pub fn file_name(url: &str) -> Result<String, Stop> {
    let url = Url::parse(url).map_err(|_| blocked())?;
    let name = url.path().rsplit('/').next().unwrap_or_default();
    let is_plain = |it: char| it.is_ascii_alphanumeric() || "_.-".contains(it);
    if name.is_empty() || name.starts_with('.') || !name.chars().all(is_plain) {
        return Err(blocked());
    }
    Ok(name.to_owned())
}

/// Follows redirects by hand, and hands the body of the answer to `take`, part by part. The question is
/// asked in a thread of its own, since one that nobody answers cannot be broken off: after a cancel it
/// is left behind, and ends with the next part or when its time is up.
pub fn open(
    rules: &Value,
    url: &str,
    limit: Duration,
    cancel: &Cancel,
    take: Take,
) -> Result<(), Stop> {
    let until = Instant::now() + limit;
    let or_failed = || failed().or_next_step();
    let mut url = Url::parse(url).map_err(|_| blocked())?;
    for _ in 0..=rules["redirects"].as_u64().unwrap_or(0) {
        if !is_allowed(&rules["hosts"], &url) {
            return Err(blocked());
        }
        let (say, parts) = sync_channel(1);
        let asked = thread::spawn({
            let url = url.clone();
            move || {
                let left = until.saturating_duration_since(Instant::now());
                let mut parts = BufWriter::with_capacity(PART, Parts(say));
                let answer = save_once(url.as_str(), left, &mut parts)?;
                parts.flush()?;
                Ok::<_, io::Error>(answer)
            }
        });
        loop {
            let part = parts.recv_timeout(LOOK_AGAIN);
            if cancel.is_cancelled() {
                return Err(Stop::cancelled());
            }
            match part {
                Ok(part) => take(&part)?,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        let answer = asked.join().map_err(|_| or_failed())?;
        let answer = answer.map_err(|error| {
            let inner = error.get_ref().and_then(|it| it.downcast_ref());
            match inner {
                Some(ureq::Error::Timeout(_)) => Stop::timeout(),
                _ => or_failed(),
            }
        })?;
        url = match (answer.status, answer.location) {
            (200..=299, _) => return Ok(()),
            (300..=399, Some(location)) => url.join(&location).map_err(|_| or_failed())?,
            _ => break,
        };
    }
    Err(or_failed())
}

/// Hands on what is written, until nobody takes it any more.
struct Parts(SyncSender<Vec<u8>>);

impl Write for Parts {
    fn write(&mut self, part: &[u8]) -> io::Result<usize> {
        let sent = self.0.send(part.to_vec());
        sent.map_err(|_| ErrorKind::BrokenPipe)?;
        Ok(part.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// `hosts` is the list: the paths of each host, as a pattern.
fn is_allowed(hosts: &Value, url: &Url) -> bool {
    let is_plain = url.username().is_empty() && url.password().is_none() && url.port().is_none();
    let paths = hosts[url.host_str().unwrap_or_default()].as_str();
    let paths = paths.filter(|_| url.scheme() == "https" && is_plain);
    paths.is_some_and(|it| {
        Regex::new(it)
            .expect("a test tries them")
            .is_match(url.path())
    })
}

#[cfg(test)]
mod tests {
    use super::{super::computer, *};

    #[test]
    fn a_name_in_an_address_never_leaves_the_folder() {
        for (url, name) in [
            (
                "https://a.invalid/b/Git-2.56.1-64-bit.exe?c=/d",
                Some("Git-2.56.1-64-bit.exe"),
            ),
            ("https://a.invalid/b/", None),
            ("https://a.invalid/.exe", None),
            ("https://a.invalid/b%2F..%2Fc.exe", None),
            ("https://a.invalid/%ED%95%9C.exe", None),
            ("https://a.invalid/b%5Cc.exe", None),
            ("no address", None),
        ] {
            assert_eq!(file_name(url).ok().as_deref(), name, "{url}");
        }
    }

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
            // Of a host with many owners only what is ours to ask for.
            (
                "https://github.com/cli/cli/releases/download/v1/a.msi",
                true,
            ),
            ("https://github.com/cli/cli/archive/refs/heads/a.zip", false),
            (
                "https://github.com/cli/other/releases/download/v1/a.msi",
                false,
            ),
            (
                "https://github.com/other/cli/releases/download/v1/a.msi",
                false,
            ),
            (
                "https://api.github.com/repos/other/cli/releases/latest",
                false,
            ),
            (
                "https://raw.githubusercontent.com/cli/cli/trunk/a.ps1",
                false,
            ),
            ("https://claude.ai/install.ps1", true),
            ("https://claude.ai/install.sh", true),
            ("https://claude.ai/install.ps1.txt", false),
            ("https://claude.ai/other/install.ps1", false),
            ("https://nodejs.org/download/index.json", false),
            ("https://cdn.ego.app/setup/macos/arm64/egolite.dmg", true),
            ("https://cdn.ego.app/setup/macos/arm64/other.dmg", false),
            ("https://registry.npmjs.org/other/latest", false),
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
        ] {
            assert_eq!(is_allowed(&hosts, &url.parse().unwrap()), allowed, "{url}");
        }
    }
}
