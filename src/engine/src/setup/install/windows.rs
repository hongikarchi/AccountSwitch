//! What Windows itself gets told: PATH, the variables and the script policy of the user (SPEC 3.5), as
//! `install-windows.ts`. The writes are scripts of PowerShell.

use serde_json::Value;

use super::step::{Context, Outcome};
use crate::{
    json,
    setup::{
        check::{list, paths::windows_list_has, text, texts},
        stop::Stop,
    },
};

/// Windows refuses a longer value.
const MOST_OF_PATH: usize = 32_000;

fn failed() -> Stop {
    let message = "Windows 설정을 바꾸지 못했습니다. 로그를 확인해 보세요.";
    Stop::failed("SETTINGS_WRITE_FAILED", message)
}

/// Runs one of the scripts that change something. `told` goes to it as variables, so no quoting can
/// break it.
fn change(context: &Context, script: &str, label: &str, told: &[(&str, &str)]) -> Result<(), Stop> {
    let script = text(&context.facts["userSettings"][script]);
    let ended = context.powershell(script, label, told)?;
    ended.map(drop).ok_or_else(failed)
}

/// Tells the programs that run. When that fails they only learn it later.
fn broadcast(context: &Context) -> Result<(), Stop> {
    let script = text(&context.facts["userSettings"]["broadcast"]);
    let told = context.powershell(script, "WM_SETTINGCHANGE", &[]);
    told.map(drop)
}

/// Sets what is missing; a policy that this may not change is up to the user.
pub fn environment(context: &Context, step: &Value) -> Result<Outcome, Stop> {
    let snapshot = context.pass.read_snapshot().ok_or_else(|| {
        let message = "Windows 설정을 읽지 못했습니다. 다시 시도해 보세요.";
        Stop::failed("CHECK_FAILED", message)
    })?;
    let policy = text(&step["executionPolicy"]);
    if policy.is_empty() || !policy.chars().all(|it| it.is_ascii_alphabetic()) {
        return Err(failed());
    }

    let folder = text(&step["userPathFolder"]);
    if !windows_list_has(text(&snapshot["userPath"]), &context.pass.path(folder)) {
        add_to_user_path(context, &[folder])?;
    }

    let mut is_changed = false;
    for (name, value) in step["userVariables"].as_object().into_iter().flatten() {
        if name == "PYTHONUTF8" && snapshot["pythonUtf8"] == *value {
            continue;
        }
        let told = [
            ("ACCOUNTSWITCH_NAME", name.as_str()),
            ("ACCOUNTSWITCH_VALUE", text(value)),
        ];
        change(
            context,
            "setVariable",
            &format!("user variable {name}"),
            &told,
        )?;
        is_changed = true;
    }
    if is_changed {
        broadcast(context)?;
    }

    let allowed = &context.item["check"]["allowedPolicies"];
    let stop = match plan(&snapshot["executionPolicy"], allowed) {
        Plan::Fine => None,
        Plan::Set => {
            let told = [("ACCOUNTSWITCH_VALUE", policy)];
            change(context, "setPolicy", "execution policy", &told)?;
            None
        }
        Plan::Blocked => {
            let message =
                "회사나 학교의 정책이 스크립트 실행을 막고 있습니다. 관리자에게 문의하세요.";
            Some(Stop::needs_user("POLICY_BLOCKED", message))
        }
        Plan::LeftAlone => {
            let message = "스크립트 실행 설정을 이미 다른 값으로 정해 두셨습니다. 그대로 뒀으니 필요하면 직접 바꾸세요.";
            Some(Stop::needs_user("POLICY_LEFT_ALONE", message))
        }
    };
    Ok(Outcome {
        stop,
        ..Outcome::ran()
    })
}

/// What to do about whether Windows lets scripts run.
#[derive(Debug, PartialEq)]
enum Plan {
    Fine,
    Set,
    /// A group policy wins over that of the user, who cannot change it from here.
    Blocked,
    /// The user chose something else on purpose.
    LeftAlone,
}

fn plan(policies: &Value, allowed: &Value) -> Plan {
    let is_allowed = |policy: &str| texts(allowed).any(|it| it == policy);
    let of_group = ["MachinePolicy", "UserPolicy"].map(|scope| text(&policies[scope]));
    let mut enforced = of_group.into_iter();
    if let Some(enforced) = enforced.find(|it| !matches!(*it, "" | "Undefined")) {
        return if is_allowed(enforced) {
            Plan::Fine
        } else {
            Plan::Blocked
        };
    }
    match policies["CurrentUser"].as_str().unwrap_or("Undefined") {
        own if is_allowed(own) => Plan::Fine,
        "Undefined" | "Restricted" => Plan::Set,
        _ => Plan::LeftAlone,
    }
}

/// Puts the folder of the item's program on the user's PATH when no PATH leads there.
pub fn ensure_on_path(context: &Context) -> Result<(), Stop> {
    let mut folders: Vec<&str> = Vec::new();
    for place in list(&context.item["install"]["pathFolders"]) {
        let (folder, program) = (text(&place["folder"]), text(&place["program"]));
        let program = context
            .pass
            .in_folder(&context.pass.path(folder), program, None);
        if program.is_some() && !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    if folders.is_empty() {
        return Ok(());
    }
    let snapshot = context.pass.read_snapshot().ok_or_else(failed)?;
    folders.retain(|folder| {
        let folder = context.pass.path(folder);
        let has = |list: &str| windows_list_has(text(&snapshot[list]), &folder);
        !has("machinePath") && !has("userPath")
    });
    match folders.is_empty() {
        true => Ok(()),
        false => add_to_user_path(context, &folders),
    }
}

/// Appends folders and tells the programs that run. When the value there cannot be read nothing is
/// written: that could only lose what the user had.
fn add_to_user_path(context: &Context, folders: &[&str]) -> Result<(), Stop> {
    let script = text(&context.facts["userSettings"]["readPath"]);
    let read = context.powershell(script, "read user PATH", &[])?;
    let read = read.ok_or_else(failed)?;
    let begins = read.find('{').ok_or_else(failed)?;
    let read = json::parse(&read.as_bytes()[begins..]).map_err(|_| failed())?;
    let before = match &read["value"] {
        Value::String(path) => path,
        Value::Null if read.get("value").is_some() => "",
        _ => return Err(failed()),
    };
    let mut path = before.to_owned();
    for folder in folders {
        path = appended(path, folder, |it| context.pass.path(it));
    }
    if path == before {
        return Ok(());
    }
    if path.encode_utf16().count() > MOST_OF_PATH {
        return Err(Stop::unexpected("the PATH of the user would get too long"));
    }
    let told = [("ACCOUNTSWITCH_VALUE", path.as_str())];
    change(context, "writePath", "write user PATH", &told)?;
    broadcast(context)
}

/// The PATH as it stands in the registry, with one more entry; the same when that is there, written
/// either way. Every other entry stays exactly as it was.
fn appended(path: String, folder: &str, expand: impl Fn(&str) -> String) -> String {
    let there: Vec<_> = path.split(';').map(&expand).collect();
    if windows_list_has(&there.join(";"), &expand(folder)) {
        return path;
    }
    let kept = path.trim_end_matches(|it: char| it == ';' || it.is_whitespace());
    let between = if kept.is_empty() { "" } else { ";" };
    format!("{kept}{between}{folder}")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn one_entry_is_appended_and_the_others_stay_as_they_were() {
        let expand = |it: &str| it.replace("%HOME%", "C:\\Users\\tester");
        for (before, after) in [
            ("", "%HOME%\\bin"),
            ("C:\\a; ;", "C:\\a;%HOME%\\bin"),
            ("%B%\\b;;C:\\a", "%B%\\b;;C:\\a;%HOME%\\bin"),
            (
                "C:\\a;c:\\users\\TESTER\\bin\\",
                "C:\\a;c:\\users\\TESTER\\bin\\",
            ),
            ("%HOME%\\bin;C:\\a", "%HOME%\\bin;C:\\a"),
        ] {
            assert_eq!(appended(before.to_owned(), "%HOME%\\bin", expand), after);
        }
    }

    #[test]
    fn a_policy_is_set_only_where_nobody_chose_one() {
        let allowed = json!(["RemoteSigned", "Bypass"]);
        for (policies, planned) in [
            (json!({}), Plan::Set),
            (json!({ "CurrentUser": "Restricted" }), Plan::Set),
            (json!({ "CurrentUser": "RemoteSigned" }), Plan::Fine),
            (json!({ "CurrentUser": "AllSigned" }), Plan::LeftAlone),
            (
                json!({ "MachinePolicy": "Undefined", "UserPolicy": "Bypass" }),
                Plan::Fine,
            ),
            (
                json!({ "MachinePolicy": "AllSigned", "CurrentUser": "Bypass" }),
                Plan::Blocked,
            ),
        ] {
            assert_eq!(plan(&policies, &allowed), planned, "{policies}");
        }
    }
}
