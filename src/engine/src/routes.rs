//! What each address answers. `access` has let the request in before.

use std::io::Read;

use serde_json::Value;

use crate::{
    access::{json_body, Refused, Request, INVALID_INPUT, NOT_FOUND},
    accounts, connections, keys, launcher, paseo,
    programs::Provider,
    setup,
};

/// What a page asked, let in already.
pub struct Asked<'a> {
    pub method: &'a str,
    /// Without what follows a `?`.
    pub path: &'a str,
    pub query: &'a str,
    request: &'a Request<'a>,
    body: &'a mut dyn Read,
}

impl Asked<'_> {
    /// The body, which is read only here.
    pub fn json(&mut self) -> Result<Value, Refused> {
        json_body(self.request, self.body)
    }

    /// The same where the page may leave the body out, and its `Content-Type` with it.
    pub fn json_if_sent(&mut self) -> Result<Option<Value>, Refused> {
        match self.request.content_type.unwrap_or_default() {
            "" => Ok(None),
            _ => self.json().map(Some),
        }
    }

    /// The value of a name in the query, as it is written there.
    pub fn in_query(&self, name: &str) -> Option<&str> {
        let mut pairs = self.query.split('&').filter_map(|it| it.split_once('='));
        pairs.find(|(it, _)| *it == name).map(|(_, value)| value)
    }
}

/// The status and the JSON, or why not.
pub type Answered = Result<(u16, Value), Refused>;

pub fn answer(request: &Request, body: &mut dyn Read) -> Answered {
    let (path, query) = request
        .target
        .split_once('?')
        .unwrap_or((request.target, ""));
    let mut asked = Asked {
        method: request.method,
        path,
        query,
        request,
        body,
    };
    let area = path.strip_prefix("/api/v1/").unwrap_or_default();
    match area.split('/').next().unwrap_or_default() {
        "launcher" => Ok((200, launch(&mut asked)?)),
        "accounts" | "providers" => accounts::answer(&mut asked),
        "github" | "cloudflare" | "vercel" => connections::answer(&mut asked),
        "secrets" => keys::answer(&mut asked),
        "setup" => setup::answer(&mut asked),
        _ => Err(NOT_FOUND),
    }
}

fn launch(asked: &mut Asked) -> Result<Value, Refused> {
    match (asked.method, asked.path) {
        ("GET", "/api/v1/launcher") => Ok(launcher::status()),
        ("POST", "/api/v1/launcher/open") => {
            let input = asked.json()?;
            let [provider, folder] = texts(&input, ["provider", "folder"])?;
            let provider = Provider::ALL.into_iter().find(|it| it.id() == provider);
            launcher::open(provider.ok_or(INVALID_INPUT)?, a_path(folder)?).map_err(conflict)
        }
        ("POST", "/api/v1/launcher/paseo") => {
            let input = asked.json()?;
            let [folder] = texts(&input, ["folder"])?;
            paseo::open(a_path(folder)?).map_err(conflict)
        }
        _ => Err(NOT_FOUND),
    }
}

/// The answer to what was asked correctly and cannot be done now.
pub fn conflict(code: &'static str) -> Refused {
    (409, code)
}

/// The values of an object that has these fields, all of them texts, and no other.
pub fn texts<'a, const N: usize>(
    input: &'a Value,
    names: [&str; N],
) -> Result<[&'a str; N], Refused> {
    let fields = input.as_object().filter(|fields| fields.len() == N);
    let mut values = [""; N];
    for (value, name) in values.iter_mut().zip(names) {
        *value = fields
            .and_then(|fields| fields.get(name)?.as_str())
            .ok_or(INVALID_INPUT)?;
    }
    Ok(values)
}

/// No longer than the Node engine takes one.
pub fn a_path(text: &str) -> Result<&str, Refused> {
    match text.chars().count() {
        ..=4096 => Ok(text),
        _ => Err(INVALID_INPUT),
    }
}
