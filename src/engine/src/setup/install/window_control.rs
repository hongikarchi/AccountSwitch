//! The quick connection to an open Rhino, Blender or ZWCAD (SPEC 3.3), as `window-control.ts`. A receipt
//! for each program says what was put where; a file that is not as its receipt says is never touched.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{
    files,
    step::{Call, Context, Outcome, POWERSHELL},
};
use crate::{
    json,
    setup::{
        check::{text, Pass},
        stop::Stop,
    },
};

const HOSTS: [&str; 3] = ["rhino", "zwcad", "blender"];

/// One program's files, its receipt and what the others hold, before anything changes.
struct Control<'a> {
    context: &'a Context<'a>,
    host: &'a str,
    /// The version that this engine brings.
    version: &'a str,
    /// First the sender, which the rows share, then the program's own, in the order of the hashes.
    files: Vec<String>,
    marker: String,
    /// The receipt as it is on the disk.
    previous: Option<Vec<u8>>,
    receipt: Value,
    /// The receipts of the other rows.
    others: Vec<Value>,
    /// The ZWCAD that is reached, for its row.
    zwcad: Option<Value>,
}

pub fn install(context: &Context) -> Result<Outcome, Stop> {
    let control = Control::read(context)?;
    let previous = previous_rhino(context);
    let is_update = control.host == "rhino" && control.receipt["version"] == previous;
    if is_update {
        let old = context.pass.files_of_control("rhino", previous);
        let hashes: Vec<_> = (0..old.len()).map(|at| control.hash(at)).collect();
        let message = "연결 파일이 바뀌어 업데이트하지 않았습니다.";
        unchanged(&old, &hashes, message)?;
    }
    if context.replace {
        control.remove()?;
        return Ok(Outcome::ran());
    }
    let contents = control.new_contents()?;
    if is_update {
        control.update_rhino(&contents)?;
    } else {
        control.add(&contents)?;
    }
    Ok(Outcome {
        note: Some("프로그램을 다시 열면 빠른 연결이 시작됩니다.".to_owned()),
        ..Outcome::ran()
    })
}

// Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
// Every use of this and of `retiredRhino` goes with it.
fn previous_rhino<'a>(context: &'a Context) -> &'a str {
    text(&context.pass.facts["previousRhino"])
}

fn failed(message: &str) -> Stop {
    Stop::failed("WINDOW_CONTROL", message)
}

impl<'a> Control<'a> {
    fn read(context: &'a Context<'a>) -> Result<Self, Stop> {
        let pass = &context.pass;
        let host = text(&context.item["check"]["host"]);
        let version = text(&pass.facts["control"][host]);
        let marker = pass.receipt_of_control(host);
        let previous = files::read(&marker)?;
        let receipt = receipt_in(pass, host, previous.as_deref())?;
        let mut others = Vec::new();
        for other in HOSTS.into_iter().filter(|it| *it != host) {
            let bytes = files::read(&pass.receipt_of_control(other))?;
            others.extend(receipt_in(pass, other, bytes.as_deref())?);
        }
        let zwcad = if host == "zwcad" {
            let snapshot = pass.read_snapshot();
            let reached = snapshot.as_ref().and_then(Pass::reached_zwcad).cloned();
            let message = "설치된 ZWCAD 전문가판을 찾지 못했습니다.";
            Some(reached.ok_or_else(|| failed(message))?)
        } else {
            None
        };
        Ok(Self {
            context,
            host,
            version,
            files: pass.files_of_control(host, version),
            marker,
            previous,
            receipt: receipt.unwrap_or_default(),
            others,
            zwcad,
        })
    }

    /// What our receipt says of a file; null when it says nothing.
    fn hash(&self, at: usize) -> &Value {
        &self.receipt["hashes"][at]
    }

    /// The sender is ours by the receipt of any row.
    fn senders(&self) -> Vec<&Value> {
        let others = self.others.iter().map(|it| &it["hashes"][0]);
        [self.hash(0)].into_iter().chain(others).collect()
    }

    /// What each of the files holds in this version.
    fn new_contents(&self) -> Result<Vec<Vec<u8>>, Stop> {
        let sender = shipped("control.exe")?;
        if let Some(zwcad) = &self.zwcad {
            return Ok(vec![sender, self.build_for_zwcad(zwcad)?]);
        }
        if self.host == "blender" {
            return Ok(vec![sender, shipped("control.py")?]);
        }
        let version = self.version;
        let about = format!(
            "name: accountswitch-control\nversion: {version}\nauthors:\n  - AccountSwitch\n\
             description: AccountSwitch window control\n"
        );
        let pointer = format!("{version}\n");
        let plugin = shipped("Control.rhp")?;
        Ok(vec![sender, plugin, about.into(), pointer.into()])
    }

    fn add(&self, contents: &[Vec<u8>]) -> Result<(), Stop> {
        let mut created = Vec::new();
        let added = self.add_noting(contents, &mut created);
        if added.is_err() {
            self.undo(&created)?;
        }
        added
    }

    fn add_noting(&self, contents: &[Vec<u8>], created: &mut Vec<String>) -> Result<(), Stop> {
        let mut hashes = Vec::new();
        for (at, (file, content)) in self.files.iter().zip(contents).enumerate() {
            let ours = match at {
                0 => self.senders(),
                _ => vec![self.hash(at)],
            };
            hashes.push(sha256(&put(file, content, &ours, created)?));
        }
        self.write_receipt(hashes, self.receipt.get("retiredRhino").cloned())?;
        created.push(self.marker.clone());
        match &self.zwcad {
            Some(zwcad) => self.register(zwcad, false, self.previous.is_some()),
            None => Ok(()),
        }
    }

    // Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
    /// Puts this version beside 1.0.0 and points Rhino's next start at it.
    fn update_rhino(&self, contents: &[Vec<u8>]) -> Result<(), Stop> {
        let mut created = Vec::new();
        let mut old_pointer = None;
        let updated = self.update_noting(contents, &mut created, &mut old_pointer);
        if updated.is_err() {
            // The pointer first: it must never name a version whose files are gone.
            if let Some(old) = old_pointer {
                files::write(&self.files[3], &old)?;
            }
            self.undo(&created)?;
        }
        updated
    }

    fn update_noting(
        &self,
        contents: &[Vec<u8>],
        created: &mut Vec<String>,
        old_pointer: &mut Option<Vec<u8>>,
    ) -> Result<(), Stop> {
        let [sender, plugin, about, pointer] = &self.files[..] else {
            unreachable!("Rhino has four files");
        };
        let kept = put(sender, &contents[0], &self.senders(), created)?;
        // The old receipt owns the shared pointer but no files in the new version's folder.
        put(plugin, &contents[1], &[], created)?;
        put(about, &contents[2], &[], created)?;
        // So `put` keeps it, and it is replaced here.
        let current = put(pointer, &contents[3], &[self.hash(3)], created)?;
        if current != contents[3] {
            files::write(pointer, &contents[3])?;
            *old_pointer = Some(current);
        }
        let own = contents[1..].iter().map(|it| sha256(it));
        let hashes = [sha256(&kept)].into_iter().chain(own).collect();
        // Rhino can still hold the old plug-in open. It goes with this row after Rhino was closed.
        self.write_receipt(hashes, Some(json!([self.hash(1), self.hash(2)])))
    }

    fn write_receipt(&self, hashes: Vec<String>, retired: Option<Value>) -> Result<(), Stop> {
        let mut receipt = json!({ "version": self.version, "hashes": hashes });
        if let Some(retired) = retired {
            receipt["retiredRhino"] = retired;
        }
        files::write(&self.marker, json::compact(&receipt).as_bytes())?;
        Ok(())
    }

    /// Takes away what was put there, the newest first, and puts an earlier receipt back.
    fn undo(&self, created: &[String]) -> Result<(), Stop> {
        for file in created.iter().rev() {
            files::remove(file)?;
        }
        if let Some(previous) = &self.previous {
            files::write(&self.marker, previous)?;
        }
        Ok(())
    }

    fn remove(&self) -> Result<(), Stop> {
        let pass = &self.context.pass;
        let mut all = self.files.clone();
        let mut hashes: Vec<_> = (0..all.len()).map(|at| self.hash(at)).collect();
        // Cleanup for versions before 0.3.41, shipped in v0.3.41 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
        if let Some(retired) = self.receipt["retiredRhino"].as_array() {
            let old = pass.files_of_control("rhino", previous_rhino(self.context));
            all.extend_from_slice(&old[1..3]);
            hashes.extend(retired);
        }
        // Only what our receipt says, and only while it is still that.
        let message = "연결 파일이 바뀌어 제거하지 않았습니다.";
        let mut saved = unchanged(&all, &hashes, message)?;
        if !self.others.is_empty() {
            saved.remove(0);
        }
        let previous = self.previous.clone();
        let previous = previous.ok_or_else(|| failed("설치 기록이 없습니다."))?;
        saved.push((&self.marker, previous));

        let take_away = || {
            for (file, _) in &saved {
                files::remove(file)?;
            }
            match &self.zwcad {
                Some(zwcad) => self.register(zwcad, true, true),
                None => Ok(()),
            }
        };
        if take_away().is_err() {
            for (file, content) in &saved {
                if files::read(file)?.is_none() {
                    files::write(file, content)?;
                }
            }
            let message = "프로그램을 닫은 뒤 빠른 연결 제거를 다시 시도하세요.";
            return Err(failed(message));
        }
        for file in &all[1..] {
            files::remove_empty_folder(folder_of(file));
        }
        files::remove_empty_folder(folder_of(&self.marker));
        Ok(())
    }

    /// Each release of ZWCAD has libraries of its own, so its file is made here, with the compiler that
    /// Windows brings.
    fn build_for_zwcad(&self, zwcad: &Value) -> Result<Vec<u8>, Stop> {
        let pass = &self.context.pass;
        let random = getrandom::u64().expect("random numbers of the system");
        let folder = pass.in_control(&format!("build-{random:016x}"));
        let names = ["plugin.cs", "pipe.cs"];
        let sources = names.map(|name| pass.join(&[&folder, name]));
        let made = pass.join(&[&folder, "AccountSwitch.Zwcad.dll"]);
        let build = || {
            for (name, file) in names.iter().zip(&sources) {
                files::write(file, &shipped(name)?)?;
            }
            let location = text(&zwcad["location"]);
            let own = ["ZwManaged.dll", "ZwDatabaseMgd.dll"];
            let own = own.map(|it| format!("/r:{}", pass.join(&[location, it])));
            let out = format!("/out:{made}");
            let mut arguments = vec![
                "/nologo",
                "/target:library",
                "/codepage:65001",
                "/r:System.Windows.Forms.dll",
                "/r:System.Core.dll",
                "/r:System.Runtime.Serialization.dll",
                "/r:Microsoft.CSharp.dll",
            ];
            let more = own.iter().chain([&out]).chain(&sources);
            arguments.extend(more.map(String::as_str));
            let compiler = "%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
            let ended = self.context.exec(&Call {
                program: &pass.path(compiler),
                arguments,
                ..Call::default()
            })?;
            let is_built = ended.is_ok_and(|it| it.code == Some(0));
            let content = files::read(&made)?.filter(|_| is_built);
            let message = "이 ZWCAD 버전에 맞는 연결 파일을 만들지 못했습니다.";
            content.ok_or_else(|| failed(message))
        };
        let built = build();
        for file in sources.iter().chain([&made]) {
            files::remove(file)?;
        }
        files::remove_empty_folder(&folder);
        built
    }

    /// Has ZWCAD load the file at its start, or not any more. `is_ours`: a key that is there already is
    /// ours by the receipt.
    fn register(&self, zwcad: &Value, removes: bool, is_ours: bool) -> Result<(), Stop> {
        let (version, language) = (text(&zwcad["version"]), text(&zwcad["language"]));
        let is_year = version.len() == 4 && version.bytes().all(|it| it.is_ascii_digit());
        let is_name = |it: u8| it.is_ascii_alphanumeric() || it == b'_' || it == b'-';
        if !is_year || language.is_empty() || !language.bytes().all(is_name) {
            return Err(failed("ZWCAD 사용자 설정을 찾지 못했습니다."));
        }
        let key = format!(
            "Software\\ZWSOFT\\ZWCAD\\{version}\\{language}\\Applications\\AccountSwitchControl"
        );
        let mut script = vec![
            "$ErrorActionPreference='Stop'",
            "$root=[Microsoft.Win32.Registry]::CurrentUser",
            "$name=$env:AS_CONTROL_KEY",
            "$dll=$env:AS_CONTROL_DLL",
            "$old=$root.OpenSubKey($name)",
        ];
        if !is_ours {
            script.push("if($old){$old.Dispose();throw 'existing key'}");
        }
        script.push("if($old){try{if($old.GetValue('LOADER') -ne $dll){throw 'foreign key'}}finally{$old.Dispose()}}");
        script.push(if removes {
            "if($old){$root.DeleteSubKey($name)}"
        } else {
            "$k=$root.CreateSubKey($name);try{$k.SetValue('LOADER',$dll);$k.SetValue('MANAGED',1);$k.SetValue('LOADCTRLS',2)}finally{$k.Dispose()}"
        });
        let script = script.join(";");
        let ended = self.context.exec(&Call {
            program: &self.context.pass.path(POWERSHELL),
            arguments: vec!["-NoProfile", "-NonInteractive", "-Command", &script],
            environment: &[("AS_CONTROL_KEY", &key), ("AS_CONTROL_DLL", &self.files[1])],
            label: Some("ZWCAD 사용자 연결 등록"),
            ..Call::default()
        })?;
        if ended.is_ok_and(|it| it.code == Some(0)) {
            return Ok(());
        }
        Err(failed("ZWCAD 사용자 연결 설정을 바꾸지 못했습니다."))
    }
}

/// `None` without a receipt. One that is none of ours ends the item, also when it is another row's.
fn receipt_in(pass: &Pass, host: &str, bytes: Option<&[u8]>) -> Result<Option<Value>, Stop> {
    let Some(bytes) = bytes else {
        return Ok(None);
    };
    let receipt = json::parse(bytes).map_err(|why| Stop::unexpected(why.to_string()))?;
    if !pass.is_receipt(host, &receipt) {
        return Err(failed("연결 설치 기록을 확인하십시오."));
    }
    Ok(Some(receipt))
}

/// The files with what they hold, or an error when one is not what the receipt says.
fn unchanged<'f>(
    all: &'f [String],
    hashes: &[&Value],
    message: &str,
) -> Result<Vec<(&'f String, Vec<u8>)>, Stop> {
    let mut contents = Vec::new();
    for (at, file) in all.iter().enumerate() {
        let is_same = |it: &Vec<u8>| hashes.get(at).is_some_and(|hash| **hash == sha256(it));
        let content = files::read(file)?.filter(is_same);
        contents.push((file, content.ok_or_else(|| failed(message))?));
    }
    Ok(contents)
}

/// Writes a missing file, keeps one whose hash is in `ours` and refuses any other. Gives what is there
/// then.
fn put(
    file: &str,
    content: &[u8],
    ours: &[&Value],
    created: &mut Vec<String>,
) -> Result<Vec<u8>, Stop> {
    let Some(existing) = files::read(file)? else {
        files::write(file, content)?;
        created.push(file.to_owned());
        return Ok(content.to_vec());
    };
    let hash = sha256(&existing);
    if !ours.iter().any(|it| **it == hash) {
        return Err(failed("다른 연결 파일이 있어 덮어쓰지 않았습니다."));
    }
    Ok(existing)
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('\\').map_or("", |(folder, _)| folder)
}

fn sha256(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A file of the fast control that this program brings (build.rs). A test has its name in it.
fn shipped(name: &str) -> Result<Vec<u8>, Stop> {
    #[cfg(feature = "stand-ins")]
    if crate::setup::stand_ins::installs_here() {
        return Ok(name.into());
    }
    let all: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/control_files.rs"));
    let found = all.iter().find(|(own, _)| *own == name);
    let missing = || Stop::unexpected(format!("control/{name} is not in this program"));
    Ok(found.ok_or_else(missing)?.1.to_vec())
}
