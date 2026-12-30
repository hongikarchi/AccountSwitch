//! An update of Claude Code that stopped after moving the old program aside and before putting the
//! new one in its place (SPEC 3.10, `claude-update.ts`).

use super::{paths::join, pc, versions::newest};

/// The version that it was putting in, when that is what happened. Only on Windows.
pub fn stuck_update(home: &str) -> Option<String> {
    let bin = join(true, &[home, ".local", "bin"]);
    let is_left_over = |name: &String| {
        let name = name.to_ascii_lowercase();
        let rest = name.strip_prefix("claude.exe.").unwrap_or_default();
        rest.starts_with("new.") || rest.starts_with("old.")
    };
    if pc::exists(&join(true, &[&bin, "claude.exe"])) || !pc::files(&bin).iter().any(is_left_over) {
        return None;
    }
    // Only a finished build is named by its version alone.
    let is_build = |name: &String| {
        let numbers: Vec<_> = name.split('.').collect();
        let is_number = |it: &&str| !it.is_empty() && it.bytes().all(|it| it.is_ascii_digit());
        numbers.len() == 3 && numbers.iter().all(is_number)
    };
    let builds = pc::files(&join(
        true,
        &[home, ".local", "share", "claude", "versions"],
    ));
    newest(builds.into_iter().filter(is_build), |name| name)
}
