//! What each address answers. `access` has let the request in before.

use std::io::Read;

use serde_json::{json, Value};

use crate::{
    access::{json_body, Refused, Request, INVALID_INPUT, NOT_FOUND},
    launcher, paseo,
    programs::Provider,
};

pub fn answer(request: &Request, body: &mut dyn Read) -> Result<Value, Refused> {
    let (path, query) = request
        .target
        .split_once('?')
        .unwrap_or((request.target, ""));
    match (request.method, path) {
        ("GET", "/api/v1/launcher") => Ok(launcher::status()),
        ("POST", "/api/v1/launcher/open") => {
            let input = json_body(request, body)?;
            let [provider, folder] = texts(&input, ["provider", "folder"])?;
            let provider = Provider::ALL.into_iter().find(|it| it.id() == provider);
            launcher::open(provider.ok_or(INVALID_INPUT)?, a_path(folder)?).map_err(conflict)
        }
        ("POST", "/api/v1/launcher/paseo") => {
            let input = json_body(request, body)?;
            let [folder] = texts(&input, ["folder"])?;
            paseo::open(a_path(folder)?).map_err(conflict)
        }
        // Whether each CLI is there. Whether it is signed in, which today's engine answers without
        // `installed=1`, comes with the accounts, and `stuck` (SPEC 3.10) with the setup.
        ("GET", "/api/v1/providers")
            if query.split('&').find(|it| it.starts_with("installed=")) == Some("installed=1") =>
        {
            let each = Provider::ALL
                .map(|it| json!({ "id": it.id(), "installed": it.program().is_some() }));
            Ok(json!(each))
        }
        _ => Err(NOT_FOUND),
    }
}

/// The answer to what was asked correctly and cannot be done now.
fn conflict(code: &'static str) -> Refused {
    (409, code)
}

/// The values of an object that has these fields, all of them texts, and no other.
fn texts<'a, const N: usize>(input: &'a Value, names: [&str; N]) -> Result<[&'a str; N], Refused> {
    let fields = input.as_object().filter(|fields| fields.len() == N);
    let mut values = [""; N];
    for (value, name) in values.iter_mut().zip(names) {
        *value = fields
            .and_then(|fields| fields.get(name)?.as_str())
            .ok_or(INVALID_INPUT)?;
    }
    Ok(values)
}

/// No longer than today's engine takes one.
fn a_path(text: &str) -> Result<&str, Refused> {
    match text.chars().count() {
        ..=4096 => Ok(text),
        _ => Err(INVALID_INPUT),
    }
}
