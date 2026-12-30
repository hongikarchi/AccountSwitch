//! The checks that only look at settings and at whether a file is there.

use regex_lite::Regex;
use serde_json::Value;

use super::{error, first_group, is, of_parts, part, paths, pc, rhino_xml, text, texts, Pass};
use crate::json;

/// The block of AccountSwitch in the profile of the shell (`shell-profile.ts`).
const PROFILE_START: &str = "# >>> AccountSwitch PATH >>>";
const PROFILE_END: &str = "# <<< AccountSwitch PATH <<<";

impl Pass {
    pub(super) fn environment(&self, spec: &Value) -> Value {
        let Some(snapshot) = &self.snapshot else {
            return error("Windows 설정을 읽지 못했습니다. 다시 확인해 보세요.");
        };
        let policy = &snapshot["executionPolicy"];
        let is_allowed = |it: &str| texts(&spec["allowedPolicies"]).any(|allowed| allowed == it);
        // A group policy wins over what the user may set.
        let of_group = ["MachinePolicy", "UserPolicy"].map(|scope| text(&policy[scope]));
        let of_group = of_group
            .into_iter()
            .find(|it| !["", "Undefined"].contains(it));
        let of_user = policy["CurrentUser"].as_str().unwrap_or("Undefined");
        let is_open = is_allowed(of_group.unwrap_or(of_user));
        let mut outcome = of_parts(vec![
            part("execution-policy", "스크립트 실행 허용", is_open),
            part(
                "user-path",
                "프로그램 경로",
                self.is_on_user_path(&self.path(text(&spec["userPathFolder"]))),
            ),
            part(
                "python-utf8",
                "한글 깨짐 방지",
                snapshot["pythonUtf8"] == spec["userVariables"]["PYTHONUTF8"],
            ),
        ]);
        if of_group.is_some() && !is_open {
            outcome["message"] =
                "회사나 학교의 정책이 스크립트 실행을 막고 있습니다. 관리자에게 문의하세요.".into();
        }
        outcome
    }

    /// SPEC 3.12: whether new terminals find the folders: by the PATH that the engine started with,
    /// which is the login shell's, or by our block in the profile.
    pub(super) fn shell_path(&self, spec: &Value) -> Value {
        let profile = self.profile().and_then(|file| pc::text(&file));
        let profile = profile.unwrap_or_default();
        let has = |folder| self.is_on_terminal_path(&self.path(folder), &profile);
        let parts = texts(&spec["folders"]);
        let parts = parts.map(|folder| part("user-path", "프로그램 경로", has(folder)));
        of_parts(parts.collect())
    }

    /// Whether a new terminal finds this folder. `profile` is what is in the file of the shell.
    pub fn is_on_terminal_path(&self, folder: &str, profile: &str) -> bool {
        let ours = profile_folders(profile, &self.home).join(":");
        paths::mac_list_has(&pc::start_path(), folder) || paths::mac_list_has(&ours, folder)
    }

    /// The same file with these folders in our block too, and nothing else of it changed. The error is
    /// what the row says about one that must stay as it is.
    pub fn profile_with(&self, profile: &str, more: &[String]) -> Result<String, &'static str> {
        let folders = [&profile_folders(profile, &self.home), more].concat();
        let line = profile_line(&folders, &self.home)
            .ok_or("경로에 쓸 수 없는 글자가 있어서 터미널 설정 파일을 그대로 뒀습니다.")?;
        with_our_line(profile, &line)
            .ok_or("터미널 설정 파일의 AccountSwitch 표시가 예상과 달라서 그대로 뒀습니다.")
    }

    /// The file that the login shell reads for a new terminal; none for a shell we do not know.
    pub fn profile(&self) -> Option<String> {
        let shell = pc::variable("SHELL").unwrap_or("/bin/zsh".to_owned());
        match shell.trim_end_matches('/').rsplit('/').next()? {
            "zsh" => {
                let folder = pc::variable("ZDOTDIR").unwrap_or_else(|| self.home.clone());
                Some(self.join(&[&folder, ".zshrc"]))
            }
            // bash reads only the first of its three that is there.
            "bash" => {
                let files = [".bash_profile", ".bash_login", ".profile"];
                let files = files.map(|name| self.join(&[&self.home, name]));
                let there = files.iter().find(|file| pc::exists(file)).cloned();
                there.or_else(|| files.into_iter().next())
            }
            _ => None,
        }
    }

    pub(super) fn file(&self, spec: &Value) -> Value {
        let places = [text(&spec["path"])]
            .into_iter()
            .chain(texts(&spec["orPaths"]));
        let Some(file) = places.map(|it| self.path(it)).find(|it| pc::exists(it)) else {
            return is("missing");
        };
        let mut outcome = is("installed");
        // It stays installed also when its version cannot be read.
        if let Some(version) = self.app_version(&file, &spec["version"]) {
            outcome["foundVersion"] = version.into();
        }
        outcome
    }

    pub fn app_version(&self, app: &str, version: &Value) -> Option<String> {
        if version == "velopack" {
            let folder = app.rsplit_once(['\\', '/'])?.0;
            let about = pc::text(&self.join(&[folder, "sq.version"]))?;
            return first_group(r"<version>\s*([^<\s]+)\s*</version>", &about);
        }
        let bundle = version["bundleId"].as_str()?;
        let about = pc::text(&self.join(&[app, "Contents/Info.plist"]))?;
        let value = |key: &str| {
            let pattern = format!(r"<key>{key}</key>\s*<string>([^<]+)</string>");
            first_group(&pattern, &about)
        };
        (value("CFBundleIdentifier")? == bundle).then(|| value("CFBundleShortVersionString"))?
    }

    /// Whether Paseo goes on after its window is closed.
    pub(super) fn paseo_settings(&self, spec: &Value) -> Value {
        let settings = pc::read(&self.path(text(&spec["file"])));
        let settings = settings.and_then(|settings| json::parse(&settings).ok());
        let is_on = settings
            .is_some_and(|settings| settings["settings"]["daemon"]["keepRunningAfterQuit"] == true);
        is(if is_on { "installed" } else { "missing" })
    }

    pub(super) fn rhino_settings(&self, spec: &Value) -> Value {
        let file = self.path(text(&spec["settingsFile"]));
        // One that is there and cannot be read may say anything.
        let is_on = pc::text(&file).map_or_else(
            || !pc::exists(&file),
            |settings| {
                let entry =
                    rhino_xml::entry(&settings, "FileSettings", "EnableFileLockingOpenWarning");
                entry.is_none_or(|it| it.trim().eq_ignore_ascii_case("true"))
            },
        );
        of_parts(vec![part("read-only-warning", "읽기 전용 경고", is_on)])
    }
}

/// The folders that our block names; none without a block.
fn profile_folders(profile: &str, home: &str) -> Vec<String> {
    let block = profile.find(PROFILE_START).and_then(|start| {
        let end = profile.find(PROFILE_END)?;
        profile.get(start + PROFILE_START.len()..end)
    });
    let line = Regex::new(r#"(?m)^export PATH="\$PATH:([^"\n]*)"\s*$"#).expect("a test tries it");
    let folders = line.captures(block.unwrap_or_default());
    let folders = folders
        .as_ref()
        .map_or("", |it| it.get(1).map_or("", |it| it.as_str()));
    let folders = folders
        .split(':')
        .filter(|folder| !folder.is_empty())
        .map(|folder| match folder.strip_prefix("$HOME") {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{home}{rest}"),
            _ => folder.to_owned(),
        });
    folders.collect()
}

/// The one line of our block. A folder under the home folder is written with `$HOME`. Within the quotes
/// `$`, a backtick, `"` and `\` mean something to the shell, so a folder with anything but plain
/// characters is refused: `None`.
fn profile_line(folders: &[String], home: &str) -> Option<String> {
    let is_plain = |it: char| it.is_ascii_alphanumeric() || "_./ -".contains(it);
    let written = folders.iter().map(|folder| {
        let in_home = folder.strip_prefix(home);
        let in_home = in_home.filter(|rest| rest.is_empty() || rest.starts_with('/'));
        let rest = in_home.unwrap_or(folder);
        let is_safe = folder.starts_with('/') && rest.chars().all(is_plain);
        let start = if in_home.is_some() { "$HOME" } else { "" };
        is_safe.then(|| format!("{start}{rest}"))
    });
    let written = written.collect::<Option<Vec<_>>>()?.join(":");
    Some(format!(r#"export PATH="$PATH:{written}""#))
}

/// Puts the line between our two marks, which come at the end when there are none (`applyMarkedBlock`
/// of `edit-file.ts`). `None` when they are not one pair in order: what they mean is a guess then.
fn with_our_line(profile: &str, line: &str) -> Option<String> {
    let has_windows_lines = profile.contains("\r\n");
    let newline = if has_windows_lines { "\r\n" } else { "\n" };
    let count = |mark| profile.matches(mark).count();
    let (before, after) = match (count(PROFILE_START), count(PROFILE_END)) {
        (0, 0) => {
            let gap = match profile {
                "" => String::new(),
                _ if profile.ends_with('\n') => newline.to_owned(),
                _ => newline.repeat(2),
            };
            let after = format!("{PROFILE_END}{newline}");
            (format!("{profile}{gap}{PROFILE_START}"), after)
        }
        (1, 1) => {
            let (before, rest) = profile.split_once(PROFILE_START)?;
            let (_, after) = rest.split_once(PROFILE_END)?;
            let after = format!("{PROFILE_END}{after}");
            (format!("{before}{PROFILE_START}"), after)
        }
        _ => return None,
    };
    Some(format!("{before}{newline}{line}{newline}{after}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_block_of_the_profile_counts() {
        let line = r#"export PATH="$PATH:$HOME/.local/bin:$HOMES/b:/opt/a""#;
        let folders = |text: &str| profile_folders(text, "/Users/a").join(":");
        let ours = format!("x\n{PROFILE_START}\n{line}\n{PROFILE_END}\n");
        assert_eq!(folders(&ours), "/Users/a/.local/bin:$HOMES/b:/opt/a");
        assert_eq!(folders(line), "");
        assert_eq!(
            folders(&format!("{PROFILE_END}\n{line}\n{PROFILE_START}")),
            ""
        );
        assert_eq!(
            folders(&format!("{PROFILE_START}\n# {line}\n{PROFILE_END}")),
            ""
        );
    }

    #[test]
    fn a_folder_is_written_so_that_the_shell_reads_just_that() {
        let line = |folder: &str| profile_line(&[folder.to_owned()], "/Users/가");
        for (folder, written) in [
            ("/Users/가", "$HOME"),
            ("/Users/가/.local/bin", "$HOME/.local/bin"),
            ("/opt/my tools/a-b_1", "/opt/my tools/a-b_1"),
        ] {
            let expected = format!(r#"export PATH="$PATH:{written}""#);
            assert_eq!(line(folder), Some(expected));
        }
        for folder in [
            "/a/$(rm -rf x)",
            "/a/`x`",
            "/a/\"b",
            "/a\\b",
            "relative/bin",
            "/a:b",
            "/a\nb",
            "/Users/가나/bin",
            "",
        ] {
            assert_eq!(line(folder), None, "{folder}");
        }
    }

    #[test]
    fn only_what_is_between_our_marks_is_written() {
        let block = |line: &str| format!("{PROFILE_START}\n{line}\n{PROFILE_END}\n");
        let changed = |profile: &str| with_our_line(profile, "new");
        assert_eq!(changed(""), Some(block("new")));
        assert_eq!(changed("a\n"), Some(format!("a\n\n{}", block("new"))));
        assert_eq!(changed("a"), Some(format!("a\n\n{}", block("new"))));
        let around = |line| format!("a\n{}b", block(line));
        assert_eq!(changed(&around("old\nolder")), Some(around("new")));
        let windows = |text: String| text.replace('\n', "\r\n");
        let of_windows = changed(&windows(around("old")));
        assert_eq!(of_windows, Some(windows(around("new"))));
        for broken in [
            PROFILE_START.to_owned(),
            PROFILE_END.to_owned(),
            format!("{PROFILE_END}\n{PROFILE_START}\n"),
            block("a").repeat(2),
        ] {
            assert_eq!(changed(&broken), None, "{broken}");
        }
    }
}
