//! PATH and the user's settings as Windows has them now (SPEC 3.5), read through PowerShell once per
//! check.

use std::{path::Path, time::Duration};

use serde_json::{json, Value};

use super::{computer, paths, pc, text, Pass};
use crate::json;

const LIMIT: Duration = Duration::from_secs(15);

impl Pass {
    /// Takes over the PATH that a new program would get, and says where it is from. When Windows does
    /// not tell, the engine keeps the one it had.
    pub(super) fn refresh_path(&mut self) -> &'static str {
        if !self.windows {
            // SPEC 3.12: no command runs for it.
            let home = Path::new(&self.home);
            pc::take_path(&computer::mac_path(&pc::start_path(), home));
            return "none";
        }
        self.snapshot = self.read_snapshot();
        let path = self.snapshot.as_ref().map(|snapshot| {
            let list = format!(
                "{};{}",
                text(&snapshot["machinePath"]),
                text(&snapshot["userPath"])
            );
            let folders = list.split(';').map(|folder| self.path(folder));
            computer::each_once(&folders.collect::<Vec<_>>().join(";"))
        });
        let Some(path) = path.filter(|path| !path.is_empty()) else {
            return "inherited";
        };
        pc::take_path(&path);
        "registry"
    }

    pub fn read_snapshot(&self) -> Option<Value> {
        let ended = pc::run(
            &pc::Request {
                // By its full path, so nothing else called that can answer.
                program: &self
                    .path("%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
                arguments: vec![
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    text(&self.facts["snapshotScript"]),
                ],
                limit: LIMIT,
                folder: None,
                environment: &[],
            },
            &self.cancel,
        );
        let ended = ended.ok().filter(|ended| ended.code == Some(0))?;
        let begins = ended.output.find('{')?;
        known(json::parse(&ended.output.as_bytes()[begins..]).ok()?)
    }

    /// Whether the folder is on the PATH that Windows keeps for this user.
    pub(super) fn is_on_user_path(&self, folder: &str) -> bool {
        let list = self.snapshot.as_ref().map(|it| text(&it["userPath"]));
        paths::windows_list_has(list.unwrap_or_default(), folder)
    }
}

/// What the script prints, when it has the form that `setup-manifest/scripts/snapshot.ps1` gives it. A
/// list of programs with another form costs only itself.
fn known(mut snapshot: Value) -> Option<Value> {
    let is_maybe_text =
        |value: Option<&Value>| value.is_some_and(|it| it.is_string() || it.is_null());
    for name in ["machinePath", "userPath", "pythonUtf8", "documents"] {
        is_maybe_text(snapshot.get(name)).then_some(())?;
    }
    let policies = snapshot["executionPolicy"].as_object()?;
    policies.values().all(Value::is_string).then_some(())?;
    let are = |list: &Value, is_right: fn(&Value) -> bool| {
        list.as_array()
            .is_some_and(|list| list.iter().all(is_right))
    };
    if !are(&snapshot["blenderInstalls"], |it| {
        let may_be = |name| it[name].is_string() || it[name].is_null();
        it["name"].is_string() && may_be("version") && may_be("location")
    }) {
        snapshot["blenderInstalls"] = json!([]);
    }
    if !are(&snapshot["zwcadInstalls"], |it| {
        let may_be = |name| it.get(name).is_none_or(Value::is_string);
        ["version", "location", "backup"]
            .iter()
            .all(|name| it[name].is_string())
            && may_be("language")
            && may_be("control")
    }) {
        // Not known, which is not the same as none.
        snapshot["zwcadInstalls"] = Value::Null;
    }
    Some(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_with_another_form_costs_only_itself() {
        let whole = json!({
            "machinePath": "C:\\Windows", "userPath": null, "pythonUtf8": "1", "documents": "D:\\",
            "executionPolicy": { "CurrentUser": "RemoteSigned" },
            "blenderInstalls": [{ "name": "Blender", "version": "", "location": null }],
            "zwcadInstalls": [{ "version": "2023", "location": "C:\\Z", "backup": "1" }],
            "zwcadCom": null,
        });
        let with = |name: &str, value: Value| {
            let mut snapshot = whole.clone();
            snapshot[name] = value;
            known(snapshot)
        };
        assert_eq!(known(whole.clone()).as_ref(), Some(&whole));
        assert_eq!(
            with("blenderInstalls", json!([1])).unwrap()["blenderInstalls"],
            json!([])
        );
        for wrong in [json!({}), json!([{ "version": "2023" }]), Value::Null] {
            assert_eq!(
                with("zwcadInstalls", wrong).unwrap()["zwcadInstalls"],
                Value::Null
            );
        }
        assert!(with("machinePath", json!(1)).is_none());
        assert!(with("executionPolicy", json!({ "UserPolicy": 1 })).is_none());
        assert!(known(json!([])).is_none());
    }
}
