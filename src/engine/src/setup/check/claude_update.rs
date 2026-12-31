//! An update of Claude Code that stopped after moving the old program aside and before putting the
//! new one in its place (SPEC 3.10, `claude-update.ts`).

use super::{paths::join, pc, versions::newest, Pass};

pub struct StuckUpdate {
    /// Where the program belongs.
    pub target: String,
    /// The program that the update was putting in.
    pub build: String,
    pub version: String,
    /// What it left beside the target: `claude.exe.new.*` and `claude.exe.old.*`.
    pub left_over: Vec<String>,
}

/// The version that it was putting in, when that is what happened. Only on Windows.
pub fn stuck_update(home: &str) -> Option<String> {
    find(home).map(|it| it.version)
}

impl Pass {
    pub fn stuck_claude(&self) -> Option<StuckUpdate> {
        self.windows.then(|| find(&self.home))?
    }
}

fn find(home: &str) -> Option<StuckUpdate> {
    let bin = join(true, &[home, ".local", "bin"]);
    let target = join(true, &[&bin, "claude.exe"]);
    if pc::exists(&target) {
        return None;
    }
    let is_left_over = |name: &String| {
        let name = name.to_ascii_lowercase();
        let rest = name.strip_prefix("claude.exe.").unwrap_or_default();
        rest.starts_with("new.") || rest.starts_with("old.")
    };
    let left_over = pc::files(&bin).into_iter().filter(is_left_over);
    let left_over: Vec<_> = left_over.map(|name| join(true, &[&bin, &name])).collect();
    if left_over.is_empty() {
        return None;
    }
    // Only a finished build is named by its version alone.
    let is_build = |name: &String| {
        let numbers: Vec<_> = name.split('.').collect();
        let is_number = |it: &&str| !it.is_empty() && it.bytes().all(|it| it.is_ascii_digit());
        numbers.len() == 3 && numbers.iter().all(is_number)
    };
    let versions = join(true, &[home, ".local", "share", "claude", "versions"]);
    let builds = pc::files(&versions).into_iter().filter(is_build);
    let version = newest(builds, |name| name)?;
    Some(StuckUpdate {
        target,
        build: join(true, &[&versions, &version]),
        version,
        left_over,
    })
}

/// With real files, whose paths are those of Windows.
#[cfg(all(test, windows))]
mod tests {
    use std::{env, fs, process};

    use super::*;

    #[test]
    fn it_stopped_midway_only_without_the_program_beside_what_it_left_and_with_a_whole_build() {
        let home = env::temp_dir().join(format!("accountswitch-stuck-{}", process::id()));
        let found = |left: &[&str], builds: &[&str]| {
            let _ = fs::remove_dir_all(&home);
            for (folder, names) in [
                (".local/bin", left),
                (".local/share/claude/versions", builds),
            ] {
                let folder = home.join(folder);
                fs::create_dir_all(&folder).unwrap();
                for name in names {
                    fs::write(folder.join(name), "").unwrap();
                }
            }
            find(home.to_str().unwrap()).map(|it| (it.version, it.left_over.len()))
        };
        let (new, old) = ("claude.exe.new.1.2.a", "claude.exe.old.1.2");
        let builds = ["2.1.329", "2.1.99", "2.1.331", "2.1.400.tmp"];
        let newest = |left| Some(("2.1.331".to_owned(), left));
        assert_eq!(found(&[new, old, "uv.exe"], &builds), newest(2));
        assert_eq!(found(&[new], &builds), newest(1));
        assert_eq!(found(&[old], &builds), newest(1));
        assert_eq!(found(&["claude.exe", new, old], &builds), None);
        assert_eq!(found(&["uv.exe"], &builds), None);
        assert_eq!(found(&[new, old], &["2.1.400.tmp"]), None);
        fs::remove_dir_all(&home).unwrap();
    }
}
