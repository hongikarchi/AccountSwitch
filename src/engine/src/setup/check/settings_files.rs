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
        let ours = profile_folders(&profile.unwrap_or_default(), &self.home);
        let start = pc::start_path();
        let has = |folder: &str| {
            paths::mac_list_has(&start, folder) || paths::mac_list_has(&ours, folder)
        };
        let folders = texts(&spec["folders"]).map(|folder| self.path(folder));
        of_parts(
            folders
                .map(|folder| part("user-path", "프로그램 경로", has(&folder)))
                .collect(),
        )
    }

    /// The file that the login shell reads for a new terminal; none for a shell we do not know.
    fn profile(&self) -> Option<String> {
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

/// The folders that our block names, as a list like PATH; empty without a block.
fn profile_folders(profile: &str, home: &str) -> String {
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
        .map(|folder| match folder.strip_prefix("$HOME") {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{home}{rest}"),
            _ => folder.to_owned(),
        });
    folders.collect::<Vec<_>>().join(":")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_block_of_the_profile_counts() {
        let line = r#"export PATH="$PATH:$HOME/.local/bin:$HOMES/b:/opt/a""#;
        let folders = |text: &str| profile_folders(text, "/Users/a");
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
}
