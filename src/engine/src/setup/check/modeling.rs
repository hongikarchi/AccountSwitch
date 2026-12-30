//! Blender, ZWCAD, and the fast control of the programs (SPEC 3.3). None of the programs is opened.

use std::hint::black_box;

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

/// The files of the fast control that this program brings (build.rs).
static SHIPPED: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/control_files.rs"));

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
        let snapshot = self.snapshot.as_ref().unwrap_or(&Value::Null);
        let Some(installs) = snapshot["zwcadInstalls"].as_array() else {
            return error("ZWCAD가 있는지 확인하지 못했습니다. 다시 확인해 보세요.");
        };
        let program = |it: &Value| {
            let folder = text(&it["location"]).trim();
            join(true, &[folder, text(&spec["program"])])
        };
        let there = installs.iter().filter(|it| pc::exists(&program(it)));
        let version = |it: &&Value| text(&it["version"]).to_owned();
        let reached = there
            .clone()
            .filter(|it| is_reached(snapshot, &program(it)));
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

    /// Whether the fast control of a program is there: its receipt, and each file as the receipt has
    /// it. `None`: a receipt that is none of ours.
    pub(super) fn window_control(&self, host: &str) -> Option<Value> {
        // The product does not get to the installs yet, so the linker would leave the files out, and
        // `scripts/build-exe.mjs` looks for them. Goes with the switch-over (ADR-062).
        black_box(SHIPPED);
        let Some(receipt) = pc::read(&self.receipt_of_control(host)) else {
            return Some(is("missing"));
        };
        let receipt = json::parse(&receipt).ok()?;
        if !self.is_receipt(host, &receipt) {
            return None;
        }
        let version = text(&self.facts["control"][host]);
        let files = self.files_of_control(host, version);
        let is_same = |(at, file): (usize, &String)| {
            pc::read(file).is_some_and(|bytes| receipt["hashes"][at] == sha256(&bytes))
        };
        // The update of a version before this one is the row's own step.
        let is_there = receipt["version"] == version
            && (host != "zwcad" || self.is_loaded_by_zwcad(&files[1]))
            && files.iter().enumerate().all(is_same);
        Some(is(if is_there { "installed" } else { "missing" }))
    }

    /// What an install of the fast control puts there.
    pub fn shipped_control(name: &str) -> Option<&'static [u8]> {
        let found = SHIPPED.iter().find(|(own, _)| *own == name);
        found.map(|(_, content)| *content)
    }

    /// Where an install of the fast control writes down what it put where.
    pub fn receipt_of_control(&self, host: &str) -> String {
        self.in_control(&format!("{host}.json"))
    }

    /// Something in the folder that the rows of the fast control share.
    pub fn in_control(&self, name: &str) -> String {
        self.path(&format!("{CONTROL}\\{name}"))
    }

    /// Whether this is what such an install wrote down.
    pub fn is_receipt(&self, host: &str, receipt: &Value) -> bool {
        let version = &receipt["version"];
        let is_previous = host == "rhino" && *version == self.facts["previousRhino"];
        receipt["hashes"].is_array() && (is_previous || *version == self.facts["control"][host])
    }

    /// The files of this version, in the order of the receipt's hashes: first the program that the rows
    /// share.
    pub fn files_of_control(&self, host: &str, version: &str) -> Vec<String> {
        let mut files = vec![self.in_control("control.exe")];
        match host {
            "rhino" => {
                let folder = "%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0\\accountswitch-control";
                let folder = self.path(folder);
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
            _ => files.push(self.in_control("AccountSwitch.Zwcad.dll")),
        }
        files
    }

    /// Whether the ZWCAD that is reached loads this file at its start.
    fn is_loaded_by_zwcad(&self, file: &str) -> bool {
        let reached = self.snapshot.as_ref().and_then(Self::reached_zwcad);
        reached.is_some_and(|it| it["control"] == file)
    }

    /// The ZWCAD that Windows starts for its COM name.
    pub fn reached_zwcad(snapshot: &Value) -> Option<&Value> {
        let program = |it: &Value| join(true, &[text(&it["location"]), "ZWCAD.exe"]);
        let mut installs = list(&snapshot["zwcadInstalls"]).iter();
        installs.find(|it| is_reached(snapshot, &program(it)))
    }
}

fn is_reached(snapshot: &Value, program: &str) -> bool {
    let com = text(&snapshot["zwcadCom"]).to_lowercase();
    com.contains(&program.to_lowercase())
}

pub(super) fn sha256(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}
