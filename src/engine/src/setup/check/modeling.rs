//! Blender, ZWCAD, and the fast control of the programs (SPEC 3.3). None of the programs is opened.

use regex_lite::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{
    commands::COMMAND, error, first_group, is, list, paths::join, pc, text, timeout, versions,
    Pass, STUCK,
};
use crate::json;

/// Where the receipts of the fast control are, and the program that all of them share.
const CONTROL: &str = "%LOCALAPPDATA%\\AccountSwitch\\control";

struct Blender {
    series: String,
    program: String,
}

impl Pass {
    /// The newest Blender in its known folder.
    fn find_blender(&self) -> Option<Blender> {
        let place = &self.facts["blenderPlace"];
        let root = self.path(text(&place["root"]));
        let found = pc::folders(&root).into_iter().filter_map(|folder| {
            let series = first_group(text(&place["folderPattern"]), &folder)?;
            let program = join(true, &[&root, &folder, text(&place["program"])]);
            pc::exists(&program).then_some(Blender { series, program })
        });
        versions::newest(found, |it| &it.series)
    }

    /// Only the known folder and only `blender.exe --version`, which ends before there is a window.
    pub(super) fn blender(&self, spec: &Value) -> Value {
        let Some(found) = self.find_blender() else {
            return self.blender_elsewhere(spec);
        };
        let with_series = |mut outcome: Value| {
            outcome["foundVersion"] = found.series.as_str().into();
            outcome
        };
        let ended = self.ask(&found.program, vec!["--version"], COMMAND);
        if ended.timed_out {
            return with_series(timeout(STUCK));
        }
        let version = (ended.code == Some(0))
            .then(|| first_group(text(&spec["versionPattern"]), &ended.output));
        let Some(version) = version.flatten() else {
            return with_series(error("Blender 버전을 읽지 못했습니다."));
        };
        let is_old = versions::is_older(&version, text(&spec["minimumVersion"]));
        let mut outcome = is(if is_old {
            "version-mismatch"
        } else {
            "installed"
        });
        outcome["foundVersion"] = version.into();
        outcome
    }

    /// A Blender in another place, from the registry only: it is never started. One whose folder has
    /// no program is what an uninstall left. Without the registry the answer is not known.
    fn blender_elsewhere(&self, spec: &Value) -> Value {
        let Some(snapshot) = &self.snapshot else {
            return error("Blender가 있는지 확인하지 못했습니다. 다시 확인해 보세요.");
        };
        let pattern = format!("(?i){}", text(&spec["uninstallNamePattern"]));
        let name = Regex::new(&pattern).expect("tests try it");
        let program = text(&spec["place"]["program"]);
        let is_there = |it: &&Value| {
            let folder = text(&it["location"]);
            name.is_match(text(&it["name"]).trim())
                && (folder.is_empty() || pc::exists(&join(true, &[folder.trim(), program])))
        };
        let there = list(&snapshot["blenderInstalls"]).iter().filter(is_there);
        let Some(found) = versions::newest(there, |it| text(&it["version"])) else {
            return is("missing");
        };
        let version = text(&found["version"]).trim();
        let place = text(&found["location"]).trim();
        let mut outcome = is("version-mismatch");
        let mut named = String::new();
        if !version.is_empty() {
            outcome["foundVersion"] = version.into();
            named = format!(" {version}");
        }
        if !place.is_empty() {
            named += &format!("({place})");
        }
        outcome["message"] = format!("다른 곳에 설치된 Blender{named}을(를) 찾았습니다.").into();
        outcome
    }

    /// ZWCAD from the registry alone: it is never started. The release that COM starts is the one that
    /// is reached, so it counts before a newer one.
    pub(super) fn zwcad(&self, spec: &Value) -> Value {
        let installs = self.snapshot.as_ref().map(|it| &it["zwcadInstalls"]);
        let Some(installs) = installs.and_then(Value::as_array) else {
            return error("ZWCAD가 있는지 확인하지 못했습니다. 다시 확인해 보세요.");
        };
        let program = |it: &Value| {
            let folder = text(&it["location"]).trim();
            join(true, &[folder, text(&spec["program"])])
        };
        let there = installs.iter().filter(|it| pc::exists(&program(it)));
        let version = |it: &&Value| text(&it["version"]).to_owned();
        let reached = there.clone().filter(|it| self.is_reached(&program(it)));
        let Some(found) = versions::newest(reached, |it| text(&it["version"]))
            .or_else(|| versions::newest(there, |it| text(&it["version"])))
        else {
            return is("missing");
        };
        let mut outcome = is("installed");
        outcome["foundVersion"] = version(&found).into();
        let backups = text(&found["backup"]).split(',');
        let backups: Vec<_> = backups.filter(|it| !it.is_empty()).collect();
        let message = if backups.is_empty() {
            "저장할 때 백업(.bak)을 만드는지 읽지 못했습니다. ZWCAD를 한 번 켰다 끈 뒤 다시 확인하세요."
        } else if backups.contains(&"0") {
            "저장할 때 백업(.bak)을 만들지 않게 되어 있습니다. ZWCAD 명령창에 ISAVEBAK을 입력하고 1로 바꾸세요."
        } else {
            // Said although nothing is wrong, so that the row shows it (SPEC 3.2).
            "저장할 때 백업(.bak) 켜짐"
        };
        outcome["message"] = message.into();
        outcome
    }

    /// Whether Windows starts this program for the COM name of ZWCAD.
    fn is_reached(&self, program: &str) -> bool {
        let com = self.snapshot.as_ref().map(|it| text(&it["zwcadCom"]));
        com.is_some_and(|com| com.to_lowercase().contains(&program.to_lowercase()))
    }

    /// Whether the fast control of a program is there: its receipt, and each file as the receipt has
    /// it. `None`: a receipt that is none of ours.
    pub(super) fn window_control(&self, host: &str) -> Option<Value> {
        let Some(receipt) = pc::read(&self.path(&format!("{CONTROL}\\{host}.json"))) else {
            return Some(is("missing"));
        };
        let receipt = json::parse(&receipt).ok()?;
        let version = &receipt["version"];
        let is_current = *version == self.facts["control"][host];
        // Its update is the row's own step.
        let is_previous = host == "rhino" && *version == self.facts["previousRhino"];
        let hashes = receipt["hashes"]
            .as_array()
            .filter(|_| is_current || is_previous)?;
        let files = self.files_of_control(host);
        let is_same = |(at, file): (usize, &String)| {
            let bytes = pc::read(file);
            bytes.is_some_and(|bytes| hashes.get(at).is_some_and(|hash| *hash == sha256(&bytes)))
        };
        let is_there = is_current
            && (host != "zwcad" || self.is_loaded_by_zwcad(&files[1]))
            && files.iter().enumerate().all(is_same);
        Some(is(if is_there { "installed" } else { "missing" }))
    }

    /// In the order of the receipt's hashes.
    fn files_of_control(&self, host: &str) -> Vec<String> {
        let mut files = vec![self.path(&format!("{CONTROL}\\control.exe"))];
        match host {
            "rhino" => {
                let folder = "%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0\\accountswitch-control";
                let folder = self.path(folder);
                let version = text(&self.facts["control"][host]);
                files.push(join(true, &[&folder, version, "net8.0", "Control.rhp"]));
                files.push(join(true, &[&folder, version, "manifest.yml"]));
                files.push(join(true, &[&folder, "manifest.txt"]));
            }
            "blender" => {
                let series = self.find_blender().map(|it| it.series);
                let other = text(&self.facts["blenderPlace"]["fallbackSeries"]);
                let series = series.as_deref().unwrap_or(other);
                files.push(self.path(&format!(
                    "%APPDATA%\\Blender Foundation\\Blender\\{series}\\scripts\\startup\\\
                     accountswitch_control.py"
                )));
            }
            _ => files.push(self.path(&format!("{CONTROL}\\AccountSwitch.Zwcad.dll"))),
        }
        files
    }

    /// Whether the ZWCAD that is reached loads this file at its start.
    fn is_loaded_by_zwcad(&self, file: &str) -> bool {
        let installs = self.snapshot.as_ref().map(|it| list(&it["zwcadInstalls"]));
        let program = |it: &Value| join(true, &[text(&it["location"]), "ZWCAD.exe"]);
        let reached = installs
            .unwrap_or_default()
            .iter()
            .find(|it| self.is_reached(&program(it)));
        reached.is_some_and(|it| it["control"] == file)
    }
}

pub(super) fn sha256(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}
