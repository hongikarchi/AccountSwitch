//! Where the setup keeps what it replaces in the settings of the AI programs (SPEC 3.11), as
//! `backupFolderOf` and `removeOldBackups` of `install-ai-settings.ts`: a folder for each run.

use regex_lite::Regex;

use super::files;
use crate::setup::check::{iso_now, pc, Pass};

/// The folder of a run that begins now. `what` names the kind: `ai-settings`, `mcp`, or a switch.
pub fn folder_of(pass: &Pass, what: &str) -> String {
    let now = iso_now().unwrap_or_default();
    let now = now.split('.').next().unwrap_or_default();
    let now = now.replace(['-', ':'], "").replace('T', "-");
    pass.join(&[&all(pass), &format!("accountswitch-{what}-{now}")])
}

/// After a run that succeeded: of its kind the very first and the newest three stay, `made` among them,
/// and the others go. Nothing goes when `made` is not there.
pub fn remove_old(pass: &Pass, what: &str, made: &str) {
    let folder = all(pass);
    for name in too_many(pc::folders(&folder), what, made) {
        // One that a program holds goes after the next run.
        let _ = files::remove(&pass.join(&[&folder, &name]));
    }
}

fn all(pass: &Pass) -> String {
    pass.join(&[&pass.home, ".claude", "backups"])
}

fn too_many(folders: Vec<String>, what: &str, made: &str) -> Vec<String> {
    let name = format!(r"^accountswitch-{what}-\d{{8}}-\d{{6}}$");
    let name = Regex::new(&name).expect("a kind is a plain word");
    let mut names: Vec<_> = folders.into_iter().filter(|it| name.is_match(it)).collect();
    // The time in the name sorts them, oldest first.
    names.sort();
    let Some(own) = names.iter().position(|it| made.ends_with(it.as_str())) else {
        return Vec::new();
    };
    names.remove(own);
    let kept = names.len().saturating_sub(2);
    names.into_iter().take(kept).skip(1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_backup_and_the_newest_three_stay() {
        let name = |day: u32| format!("accountswitch-mcp-2026120{day}-010203");
        let mut folders: Vec<_> = (1..=6).rev().map(name).collect();
        folders.push("accountswitch-ai-settings-20261203-010203".to_owned());
        folders.push("accountswitch-mcp-20261203".to_owned());
        folders.push("mine".to_owned());
        let old = |made: &str| too_many(folders.clone(), "mcp", made);
        assert_eq!(old(&format!("/a/{}", name(6))), [name(2), name(3)]);
        // Also when the clock went back since the others were made.
        assert_eq!(old(&format!("/a/{}", name(1))), [name(3), name(4)]);
        assert!(old(&format!("/a/{}", name(7))).is_empty());
    }
}
