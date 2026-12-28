//! macOS: Claude Code keeps its login in the login keychain, not in `.credentials.json`. The value is
//! the same JSON. Items are read and written with Apple's own `security`, as Claude Code does, so that
//! the keychain never asks for permission.

use std::{path::Path, time::Duration};

use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

use super::Failed;
use crate::{
    programs::variable,
    running::{hidden, of_system, Run},
};

// The absolute path, never one found on PATH: this reads and writes credentials.
const SECURITY: &str = "/usr/bin/security";
const NOT_FOUND: i32 = 44;
const LIMIT: Duration = Duration::from_secs(5);

/// The name of the item that Claude Code uses for a folder (`None`: `~/.claude`): that of the folder
/// exactly as `CLAUDE_CONFIG_DIR` gives it.
pub fn item_of(folder: Option<&Path>) -> String {
    let name = "Claude Code-credentials";
    let Some(folder) = folder else {
        return name.to_owned();
    };
    let folder: String = folder.to_string_lossy().nfc().collect();
    let digest = Sha256::digest(folder.as_bytes());
    let digits: String = digest
        .iter()
        .take(4)
        .map(|it| format!("{it:02x}"))
        .collect();
    format!("{name}-{digits}")
}

pub fn get(item: &str) -> Result<Option<String>, Failed> {
    let found = security(&["find-generic-password", "-a", &account(), "-s", item, "-w"])?;
    // One line end is the program's.
    Ok(found.map(|it| it.strip_suffix('\n').unwrap_or(&it).to_owned()))
}

pub fn set(item: &str, value: &str) -> Result<(), Failed> {
    // Hex keeps any character intact; -U replaces an existing item.
    let hex: String = value.bytes().map(|it| format!("{it:02x}")).collect();
    let account = account();
    let add = [
        "add-generic-password",
        "-U",
        "-a",
        &account,
        "-s",
        item,
        "-X",
        &hex,
    ];
    security(&add).map(drop)
}

pub fn delete(item: &str) -> Result<(), Failed> {
    security(&["delete-generic-password", "-a", &account(), "-s", item]).map(drop)
}

/// What it printed, or `None` when there is no such item.
fn security(arguments: &[&str]) -> Result<Option<String>, Failed> {
    let mut command = of_system(Path::new(SECURITY));
    match Run::within(LIMIT).of(command.args(arguments)) {
        Ok(ended) if ended.code == Some(0) => Ok(Some(ended.output)),
        Ok(ended) if ended.code == Some(NOT_FOUND) => Ok(None),
        // Locked, denied, timed out or missing: never taken for "no login".
        _ => Err(Failed::Known("KEYCHAIN_UNAVAILABLE")),
    }
}

/// The user of this Mac, under whose name the items are.
fn account() -> String {
    if let Some(user) = variable("USER") {
        return user.to_string_lossy().into_owned();
    }
    let named = Run::within(LIMIT).of(hidden("/usr/bin/id").arg("-un"));
    let named = named.map(|it| it.output.trim().to_owned());
    let named = named.ok().filter(|it| !it.is_empty());
    named.unwrap_or_else(|| "claude-code-user".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_folder_has_an_item_of_its_own() {
        let name = "Claude Code-credentials";
        assert_eq!(item_of(None), name);
        // As Claude Code gives it out: the first digits of the SHA-256 of these letters.
        let folder = "/Users/someone/one";
        assert_eq!(item_of(Some(folder.as_ref())), format!("{name}-35fad286"));
        // The Finder writes an accent as a letter of its own.
        let [one, two] = ["/donn\u{e9}es", "/donne\u{301}es"].map(|it| item_of(Some(it.as_ref())));
        assert_eq!(one, two);
    }

    /// The real login keychain, with an item that is there for this test only.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_value_comes_back_exactly_and_a_missing_item_is_none() {
        struct Item(String);
        impl Drop for Item {
            fn drop(&mut self) {
                let _ = delete(&self.0);
            }
        }
        let Item(item) = &Item(format!("AccountSwitch-test-{}", crate::access::token()));
        assert_eq!(get(item).unwrap(), None);
        // Only plain letters: `security` gives any other text back as hex, and it counts as unreadable.
        let long = format!(
            "{{\"claudeAiOauth\":{{\"note\":\"{}\"}}}}",
            "x".repeat(6000)
        );
        for value in [long.as_str(), "{\"b\":1}"] {
            set(item, value).unwrap();
            assert_eq!(get(item).unwrap().as_deref(), Some(value));
        }
        delete(item).unwrap();
        assert_eq!(get(item).unwrap(), None);
        // Deleting what is not there is no error.
        delete(item).unwrap();
    }
}
