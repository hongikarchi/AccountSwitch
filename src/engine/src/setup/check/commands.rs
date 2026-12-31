//! The checks that start a command: programs, packages of Python, plugins of Claude Code.

use std::{io::ErrorKind, time::Duration};

use serde_json::{json, Value};

use super::{
    error, first_group, is, list, paths, pc, pc::Request, stuck_update, text, texts, timeout,
    versions, Pass, STUCK,
};
use crate::{json, programs::Provider, running::Ended};

pub(super) const COMMAND: Duration = Duration::from_secs(15);
const PYTHON: Duration = Duration::from_secs(30);
/// What Windows starts by the name of a program, in this order.
const EXTENSIONS: [&str; 4] = [".exe", ".cmd", ".bat", ".com"];

/// A program that was found.
pub struct Program {
    pub file: String,
    on_path: bool,
}

impl Pass {
    /// PATH first, then the item's known folders. A file that is `skipped` does not count.
    pub fn find(
        &self,
        program: &str,
        known_folders: &Value,
        skipped: Option<&str>,
    ) -> Option<Program> {
        let in_folder = |folder: &str| self.in_folder(folder, program, skipped);
        let path = pc::variable("PATH").unwrap_or_default();
        // An entry that is no full path means nothing to an engine.
        let mut folders = path
            .split(if self.windows { ';' } else { ':' })
            .filter(|folder| paths::is_absolute(self.windows, folder));
        let on_path = folders.find_map(in_folder);
        let is_on_path = on_path.is_some();
        let file = on_path.or_else(|| {
            let mut folders = texts(known_folders).map(|folder| self.path(folder));
            folders.find_map(|folder| in_folder(&folder))
        });
        Some(Program {
            file: file?,
            on_path: is_on_path,
        })
    }

    /// The file of a program in this folder.
    pub fn in_folder(&self, folder: &str, program: &str, skipped: Option<&str>) -> Option<String> {
        let there = |file: String| pc::exists(&file).then_some(file);
        let file = if self.windows {
            let mut names = EXTENSIONS.iter().map(|it| format!("{program}{it}"));
            names.find_map(|name| there(self.join(&[folder, &name])))
        } else {
            there(self.join(&[folder, program]))
        };
        file.filter(|file| Some(file.as_str()) != skipped)
    }

    /// A `node` that Claude Code finds, for our hooks.
    pub(super) fn has_node(&self) -> bool {
        self.find("node", &Value::Null, None).is_some()
    }

    /// What a command printed; nothing when it could not be started.
    pub(super) fn ask(&self, program: &str, arguments: Vec<&str>, limit: Duration) -> Ended {
        let request = Request {
            program,
            arguments,
            limit,
            folder: None,
            environment: &[],
        };
        self.run(&request).unwrap_or_default()
    }

    pub(super) fn command(&self, spec: &Value, pinned: Option<&str>) -> Value {
        // Asked first, so that a command that hangs changes nothing.
        let has_file = !self.require_command
            && texts(&spec["orFilesExist"]).any(|file| pc::exists(&self.path(file)));
        let otherwise = |outcome| if has_file { is("installed") } else { outcome };
        let mut found_version = None;
        let mut not_on_path = false;
        // Apple's stub would open an install window, so without the tools it is not looked at at all.
        let tools = &spec["developerTools"];
        let skipped =
            (!tools.is_null() && !self.has_developer_tools(tools)).then(|| text(&tools["stub"]));
        for (at, command) in list(&spec["commands"]).iter().enumerate() {
            let program = self.find(text(&command["program"]), &spec["knownFolders"], skipped);
            let Some(program) = program else {
                return otherwise(is("missing"));
            };
            not_on_path |= !program.on_path;
            let ended = self.run(&Request {
                program: &program.file,
                arguments: texts(&command["args"]).collect(),
                limit: COMMAND,
                folder: None,
                environment: &[],
            });
            let ended = match ended {
                Err(failed) if failed.kind() != ErrorKind::NotFound => {
                    return otherwise(error("프로그램을 실행하지 못했습니다."));
                }
                ended => ended.unwrap_or_default(),
            };
            if ended.timed_out {
                return otherwise(timeout(STUCK));
            }
            if ended.code != Some(0) {
                return otherwise(is("missing"));
            }
            if let (0, Some(pattern)) = (at, command["versionPattern"].as_str()) {
                let printed = format!("{}\n{}", ended.output, ended.errors);
                found_version = first_group(pattern, &printed);
            }
        }
        let wanted = spec["acceptVersion"].as_str().or(pinned);
        let found = found_version.as_deref();
        let is_right = found.is_none_or(|found| versions::matches(wanted, found));
        let mut outcome = is(if is_right {
            "installed"
        } else {
            "version-mismatch"
        });
        if let Some(found) = found_version {
            outcome["foundVersion"] = found.into();
        }
        if not_on_path {
            outcome["notOnPath"] = true.into();
        }
        outcome
    }

    /// SPEC 3.12: the selector answers, and the folder it names holds the tool.
    fn has_developer_tools(&self, tools: &Value) -> bool {
        let ended = self.ask(text(&tools["selector"]), vec!["-p"], COMMAND);
        let folder = ended.output.trim();
        ended.code == Some(0)
            && !folder.is_empty()
            && pc::exists(&self.join(&[folder, text(&tools["tool"])]))
    }

    /// Installed is decided by the file; the version is only told when the program answers.
    pub(super) fn cli(&self, spec: &Value) -> Value {
        let is_claude = spec["provider"] == Provider::Claude.id();
        let provider = if is_claude {
            Provider::Claude
        } else {
            Provider::Codex
        };
        let Some(program) = pc::program(provider) else {
            let mut outcome = is("missing");
            let stuck = (is_claude && self.windows).then(|| stuck_update(&self.home));
            if let Some(version) = stuck.flatten() {
                outcome["message"] = format!(
                    "업데이트가 중간에 멈춰서 Claude Code가 빠졌습니다. 받아 둔 새 버전({version})으로 \
                     고칠 수 있습니다. 계정은 그대로입니다."
                )
                .into();
            }
            return outcome;
        };
        let mut outcome = is("installed");
        let ended = self.ask(&program, vec!["--version"], COMMAND);
        let version = (ended.code == Some(0))
            .then(|| first_group(text(&spec["versionPattern"]), &ended.output));
        if let Some(version) = version.flatten() {
            outcome["foundVersion"] = version.into();
        }
        outcome
    }

    pub(super) fn pip(&self, spec: &Value) -> Value {
        let python = format!("-{}", text(&spec["python"]));
        let before = [&python, "-m", "pip", "--disable-pip-version-check", "show"];
        // pip fails when it finds none, and names each one it found whatever its code says.
        let mut outcome = self.packages(spec, &spec["launcher"], &before, |_| true);
        let is_known = matches!(text(&outcome["status"]), "installed" | "missing");
        if is_known && !self.has_runtime(spec) {
            outcome["status"] = "missing".into();
            outcome["message"] =
                "Microsoft C++ 지원 파일이 없어서 일부 패키지를 쓸 수 없습니다.".into();
        }
        outcome
    }

    /// Whether Microsoft's C++ runtime is there, which some packages load (SPEC 3.3).
    pub fn has_runtime(&self, spec: &Value) -> bool {
        pc::exists(&self.path(text(&spec["runtime"])))
    }

    pub(super) fn python_packages(&self, spec: &Value) -> Value {
        let before = ["-c", text(&self.facts["findPackages"])];
        self.packages(spec, &spec["program"], &before, |ended| {
            ended.code == Some(0)
        })
    }

    /// Asks a Python which of the packages it has. It prints a line `Name: <package>` for each.
    fn packages(
        &self,
        spec: &Value,
        python: &Value,
        before: &[&str],
        has_worked: fn(&Ended) -> bool,
    ) -> Value {
        let missing = |packages: Value| json!({ "status": "missing", "missingPackages": packages });
        let packages = &spec["packages"];
        let Some(python) = self.find(text(python), &spec["knownFolders"], None) else {
            return missing(packages.clone());
        };
        let arguments = before.iter().copied().chain(texts(packages)).collect();
        let ended = self.ask(&python.file, arguments, PYTHON);
        if ended.timed_out {
            return timeout(STUCK);
        }
        if !has_worked(&ended) {
            return error("Python을 실행하지 못했습니다. 다시 확인해 보세요.");
        }
        let names = ended
            .output
            .lines()
            .filter_map(|line| line.strip_prefix("Name:"));
        let found: Vec<_> = names.map(package_key).collect();
        let is_missing = |name: &&str| !found.contains(&package_key(name));
        let left: Vec<_> = texts(packages).filter(is_missing).collect();
        if left.is_empty() {
            is("installed")
        } else {
            missing(json!(left))
        }
    }

    /// A plugin of Claude Code. `None`: its list is none.
    pub(super) fn plugin(&self, plugin: &str) -> Option<Value> {
        let Some(program) = pc::program(Provider::Claude) else {
            return Some(is("missing"));
        };
        let listed = self.plugins.get_or_init(|| {
            // It writes `~/.claude.json`, so never during an account switch (SPEC 3.7).
            let _lock = pc::lock(&self.cancel)?;
            let request = Request {
                program: &program,
                arguments: vec!["plugin", "list", "--json"],
                limit: COMMAND,
                folder: Some(&self.home),
                environment: &[],
            };
            Some(self.run(&request).unwrap_or_default())
        });
        let Some(listed) = listed.as_ref().filter(|ended| !ended.timed_out) else {
            return Some(timeout(STUCK));
        };
        if listed.code != Some(0) {
            return Some(error("Claude Code 설치 목록을 확인하지 못했습니다."));
        }
        let plugins = json::parse(listed.output.as_bytes()).ok()?;
        let is_known = |it: &Value| {
            it["id"].is_string() && it["scope"].is_string() && it["enabled"].is_boolean()
        };
        let plugins = plugins.as_array().filter(|all| all.iter().all(is_known))?;
        let ours = |it: &&Value| it["id"] == plugin && it["scope"] == "user";
        let mut outcome = is("installed");
        match plugins.iter().find(ours) {
            None => outcome = is("missing"),
            Some(ours) if ours["enabled"] == false => outcome["message"] = "꺼짐".into(),
            Some(_) => {}
        }
        Some(outcome)
    }
}

/// One spelling for a package, as PyPI has it: `Pillow`, `python_dotenv` and `python-dotenv` compare
/// by this.
fn package_key(name: &str) -> String {
    let name = name.trim().to_lowercase();
    let mut key = String::new();
    for it in name.chars() {
        let is_sign = matches!(it, '-' | '_' | '.');
        if !(is_sign && key.ends_with('-')) {
            key.push(if is_sign { '-' } else { it });
        }
    }
    key
}

#[cfg(test)]
mod tests {
    use super::package_key;

    #[test]
    fn a_package_has_one_spelling() {
        assert_eq!(package_key(" Python_.dotenv\r"), "python-dotenv");
        assert_eq!(package_key("zope.interface"), "zope-interface");
    }
}
