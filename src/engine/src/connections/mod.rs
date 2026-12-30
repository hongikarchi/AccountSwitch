//! The connections of the 키 tab: GitHub, Cloudflare and Vercel, each signed in by its own program
//! (SPEC 8.6, 8.7).

mod cloudflare;
mod find;
mod git_settings;
mod github;
mod service;
#[cfg(feature = "stand-ins")]
mod stand_ins;
mod text;
mod vercel;

use std::{error::Error, path::Path};

use serde_json::Map;

use crate::{
    access::{INVALID_INPUT, NOT_FOUND},
    routes::{conflict, Answered, Asked},
};
use service::Connection;

static GITHUB: Connection = Connection::to(github::GITHUB);
static CLOUDFLARE: Connection = Connection::to(cloudflare::CLOUDFLARE);
static VERCEL: Connection = Connection::to(vercel::VERCEL);

/// Called once, before the first question. An error ends the engine.
pub fn start(_data_folder: &Path) -> Result<(), Box<dyn Error>> {
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile, which begins nothing any more.
pub fn end() {
    let all = [&GITHUB, &CLOUDFLARE, &VERCEL];
    for connection in all {
        connection.end();
    }
    for connection in all {
        connection.wait_for_end();
    }
}

pub fn answer(asked: &mut Asked) -> Answered {
    let area = asked.path.strip_prefix("/api/v1/").unwrap_or_default();
    let (service, what) = match area.split_once('/') {
        Some((service, what)) => (service, Some(what)),
        None => (area, None),
    };
    let connection = match service {
        "github" => &GITHUB,
        "cloudflare" => &CLOUDFLARE,
        "vercel" => &VERCEL,
        _ => return Err(NOT_FOUND),
    };
    let what = match (asked.method, what) {
        ("GET", None) => {
            let status = connection.while_asked(|| connection.status());
            return Ok((200, status.answer()));
        }
        ("POST", Some(what @ ("login" | "cancel" | "logout"))) => what,
        ("POST", Some("git")) if service == "github" => "git",
        _ => return Err(NOT_FOUND),
    };
    if !asked.json()?.as_object().is_some_and(Map::is_empty) {
        return Err(INVALID_INPUT);
    }
    let status = connection.while_asked(|| match what {
        "login" => connection.log_in(),
        "cancel" => Ok(connection.cancel()),
        "logout" => connection.log_out(),
        _ => connection.fill_git(),
    });
    let code = if what == "login" { 202 } else { 200 };
    Ok((code, status.map_err(conflict)?.answer()))
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Map, Value};

    use super::{
        cloudflare,
        git_settings::{read_account, read_setting, Account, Setting, Settings},
        github, text, vercel,
    };

    /// `tests/connection-answers.test.mjs` shows that the Node engine takes the same from it.
    fn table() -> Value {
        let table = include_str!("../../../../tests/helpers/engine/connection-answers.json");
        serde_json::from_str(table).unwrap()
    }

    #[test]
    fn what_the_programs_print_is_read_as_today() {
        let table = table();
        let same = |rows: &str, answer: &dyn Fn(&Value) -> Option<Value>| {
            for row in table[rows].as_array().unwrap() {
                assert_eq!(answer(row).as_ref(), row.get("says"), "{rows}: {row}");
            }
        };
        let code = |row: &Value| Some(i32::try_from(row["code"].as_i64()?).unwrap());
        let text = |row: &Value, name| row[name].as_str().unwrap_or_default().to_owned();
        let output = |row: &Value| match row.get("json") {
            Some(json) => json.to_string(),
            None => text(row, "output"),
        };

        for (service, read) in [
            ("github", github::read_state as fn(_, &str, &str) -> _),
            ("cloudflare", cloudflare::read_state),
            ("vercel", vercel::read_state),
        ] {
            same(service, &|row| {
                Some(read(code(row), &output(row), &text(row, "errors")).answer())
            });
        }
        same("cloudflareAddress", &|row| {
            cloudflare::login_address(&text(row, "seen")).map(Value::from)
        });
        same("vercelCode", &|row| {
            vercel::login_code(&text(row, "seen")).map(Value::from)
        });
        same("gitAccount", &|row| {
            let Account { id, login, name } = read_account(code(row), &output(row))?;
            Some(json!({ "id": id, "login": login, "name": name }))
        });
        same("gitSetting", &|row| {
            Some(match read_setting(code(row), &output(row)) {
                Setting::Set(value) => json!({ "kind": "set", "value": value }),
                Setting::Unset => json!({ "kind": "unset" }),
                Setting::Broken => json!({ "kind": "broken" }),
            })
        });
    }

    #[test]
    fn what_a_sign_in_prints_is_read_as_today() {
        for row in table()["signIn"].as_array().unwrap() {
            let service = match row["service"].as_str() {
                Some("github") => github::GITHUB,
                Some("cloudflare") => cloudflare::CLOUDFLARE,
                _ => vercel::VERCEL,
            };
            let seen = row["seen"].as_str().unwrap();
            let mut job = Map::new();
            for seen in [seen, row["then"].as_str().unwrap_or(seen)] {
                (service.read_login)(seen, &mut job);
            }
            assert_eq!(Value::Object(job), row["shows"], "{row}");
            assert_eq!(
                (service.login_failure)(seen),
                row["failure"].as_str(),
                "{row}"
            );
            let saved = text::contains(seen, service.saved);
            assert_eq!(saved, row["saved"] == true, "{row}");
        }
    }

    #[test]
    fn only_what_is_missing_of_gits_settings_is_written() {
        let octo_cat = Account {
            id: 7,
            login: "octo-cat".into(),
            name: "Octo Cat".into(),
        };
        for row in table()["gitMissing"].as_array().unwrap() {
            // A text is set, null is not, and with false git cannot read it.
            let setting = |at: usize| match &row["settings"][at] {
                Value::String(value) => Setting::Set(value.clone()),
                Value::Null => Setting::Unset,
                _ => Setting::Broken,
            };
            let settings = Settings {
                name: setting(0),
                email: setting(1),
                long_paths: setting(2),
            };
            let account = (row["account"] == true).then_some(&octo_cat);
            for (system, windows) in [("windows", true), ("mac", false)] {
                let missing = settings.missing(account, windows).map(|it| json!(it));
                assert_eq!(missing.as_ref(), row.get(system), "{row}");
            }
            let incomplete = [true, false].map(|windows| settings.are_incomplete(windows));
            assert_eq!(json!(incomplete), row["incomplete"], "{row}");
        }
    }
}
