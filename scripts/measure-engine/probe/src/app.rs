//! Who may ask, and what each address answers: the page's addresses of SPEC 2.5, with the cookie and
//! the origin check of `src/server/access.ts`.

use std::{
    borrow::Cow,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use serde_json::{json, Value};

use crate::{
    check, clock,
    data::{self, Accounts, Answer, Report, Settings, Usage, Window},
};

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

/// The largest body a request may have.
pub const MOST: usize = 64 * 1024;

pub struct Request<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub host: Option<&'a str>,
    pub origin: Option<&'a str>,
    pub cookie: Option<&'a str>,
    pub body: &'a [u8],
}

pub struct Reply {
    pub status: u16,
    /// Names and values; the length and the connection are the server's.
    pub headers: Vec<(&'static str, Cow<'static, str>)>,
    pub body: Cow<'static, [u8]>,
}

pub struct App {
    pub folder: PathBuf,
    /// The token of the launch link, and what the cookie holds.
    pub bootstrap: String,
    session: String,
    port: u16,
    /// Parsed once and kept, as the engine keeps its catalog.
    catalog: Value,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    use_of: Option<(Answer, String)>,
    last_check: Option<Report>,
    /// The first look at the setup reads the registry's PATH, once per engine.
    path_read: bool,
    /// What the file for the chats holds.
    written: Option<String>,
}

type Refused = (u16, &'static str);

impl App {
    pub fn new(folder: PathBuf, port: u16) -> Arc<Self> {
        Arc::new(Self {
            folder,
            bootstrap: token(),
            session: token(),
            port,
            catalog: serde_json::from_str(CATALOG).expect("the catalog"),
            state: Mutex::default(),
        })
    }

    pub fn answer(&self, request: &Request) -> Reply {
        self.route(request).unwrap_or_else(|(status, code)| {
            json_reply(status, &json!({ "code": code }))
        })
    }

    fn route(&self, request: &Request) -> Result<Reply, Refused> {
        let forbidden = (403, "FORBIDDEN");
        let authority = format!("127.0.0.1:{}", self.port);
        // Only this address, never another site's page (DNS rebinding, cross-site requests).
        if request.host != Some(&authority) {
            return Err(forbidden);
        }
        let own = request.origin.map(|o| o.strip_prefix("http://") == Some(&authority));
        if own == Some(false) {
            return Err(forbidden);
        }
        let (path, query) = request.target.split_once('?').unwrap_or((request.target, ""));
        if !path.starts_with("/api/") {
            return page(request.method, path);
        }
        if request.method != "GET" && own != Some(true) {
            return Err(forbidden);
        }
        if (request.method, path) == ("POST", "/api/v1/session") {
            return self.sign_in(request.body);
        }
        let name = format!("accountswitch_{}=", self.port);
        let cookie = request
            .cookie
            .and_then(|all| all.split(';').find_map(|one| one.trim().strip_prefix(&name)));
        if !cookie.is_some_and(|value| equal(value, &self.session)) {
            return Err((401, "UNAUTHORIZED"));
        }

        let value = match (request.method, path) {
            ("GET", "/api/v1/accounts") => json!(self.accounts()),
            ("GET", "/api/v1/accounts/login") => json!([]),
            ("GET", "/api/v1/accounts/usage") => json!({
                "settings": self.settings(),
                "accounts": self.usage(),
                "autoSwitch": {},
            }),
            ("GET", "/api/v1/providers") if query == "installed=1" => {
                let there = |name| std::env::var_os(name).is_some_and(|f| fs::metadata(f).is_ok());
                json!([
                    { "id": "claude-cli", "installed": there("ACCOUNTSWITCH_CLAUDE_PATH") },
                    { "id": "codex-cli", "installed": there("ACCOUNTSWITCH_CODEX_PATH") },
                ])
            }
            ("GET", "/api/v1/launcher") => json!({ "terminal": true, "paseo": false }),
            ("GET", "/api/v1/setup") => self.setup(),
            ("POST", "/api/v1/setup/check") => {
                let report = check::run(&self.folder, &self.catalog);
                let value = json!(report);
                self.state.lock().unwrap().last_check = Some(report);
                value
            }
            _ => return Err((404, "NOT_FOUND")),
        };
        Ok(json_reply(200, &value))
    }

    fn sign_in(&self, body: &[u8]) -> Result<Reply, Refused> {
        let input: Value = serde_json::from_slice(body).map_err(|_| (400, "INVALID_INPUT"))?;
        if !equal(input["token"].as_str().unwrap_or(""), &self.bootstrap) {
            return Err((401, "UNAUTHORIZED"));
        }
        let mut reply = json_reply(200, &json!({ "authenticated": true }));
        let cookie = format!(
            "accountswitch_{}={}; HttpOnly; SameSite=Strict; Path=/",
            self.port, self.session
        );
        reply.headers.push(("Set-Cookie", cookie.into()));
        Ok(reply)
    }

    fn accounts(&self) -> Accounts {
        data::read(&self.folder.join("profiles/profiles.json"))
    }

    fn settings(&self) -> Settings {
        data::read(&self.folder.join("profiles/usage-settings.json"))
    }

    fn usage(&self) -> Vec<Usage> {
        let known = self.state.lock().unwrap().use_of.clone();
        let window = |percent, ahead| Window {
            percent,
            resets_at: clock::iso(ahead),
        };
        let (session, weekly, at) = match known {
            Some((answer, at)) => (answer.five_hour, answer.seven_day, at),
            None => (window(41.0, 9_000), window(63.0, 300_000), clock::iso(0)),
        };
        self.accounts()
            .profiles
            .into_iter()
            .map(|account| Usage {
                provider: account.provider,
                id: account.id,
                signed_in: true,
                plan: "made up",
                session: session.clone(),
                weekly: weekly.clone(),
                state: "ok",
                checked_at: at.clone(),
            })
            .collect()
    }

    fn setup(&self) -> Value {
        let first = !std::mem::replace(&mut self.state.lock().unwrap().path_read, true);
        if first {
            check::path(&self.folder);
        }
        let file = self.folder.join("setup-state.json");
        let state: Value = data::read(&file);
        json!({
            "platform": check::PLATFORM,
            "supported": true,
            "catalog": self.catalog,
            "lastCheck": self.state.lock().unwrap().last_check,
            "stateFile": if state.is_null() { "missing" } else { "ok" },
            "state": state,
            "runActive": false,
            "autoOpen": { "open": false, "stateFileExists": false, "claudeInstalled": true },
        })
    }

    pub fn used(&self, answer: Answer) {
        self.state.lock().unwrap().use_of = Some((answer, clock::iso(0)));
    }

    /// What the engine does each minute (`auto-switch.ts`, `low-usage.ts`): the settings, the sign of
    /// a prompt, the use of the account in use, and a small file when that changed.
    pub fn tick(&self) {
        let settings = self.settings();
        let folder = self.folder.join("low-usage");
        let prompted = fs::metadata(folder.join("prompt")).is_ok();
        let least = f64::from(settings.threshold) - 10.0;
        let short: Vec<_> = self
            .usage()
            .into_iter()
            .filter(|row| row.session.percent.max(row.weekly.percent) >= least)
            .map(|row| json!({ "id": row.id, "resetsAt": row.session.resets_at }))
            .collect();
        let text = json!({ "autoSwitch": settings.auto_switch, "prompted": prompted, "short": short })
            .to_string();
        let mut state = self.state.lock().unwrap();
        if state.written.as_ref() == Some(&text) {
            return;
        }
        let written = fs::create_dir_all(&folder)
            .and_then(|()| data::replace(&folder.join("account.json"), &text));
        if written.is_ok() {
            state.written = Some(text);
        }
    }
}

fn json_reply(status: u16, value: &Value) -> Reply {
    Reply {
        status,
        headers: vec![
            ("Content-Type", "application/json; charset=utf-8".into()),
            ("Cache-Control", "no-store".into()),
        ],
        body: serde_json::to_vec(value).expect("JSON").into(),
    }
}

/// A file of the built page, from the binary itself: nothing is copied.
fn page(method: &str, path: &str) -> Result<Reply, Refused> {
    let name = if path == "/" { "index.html" } else { &path[1..] };
    let file = PAGE
        .iter()
        .find(|(file, _)| method == "GET" && *file == name)
        .ok_or((404, "NOT_FOUND"))?;
    let (kind, policy) = match name.rsplit('.').next() {
        Some("html") => ("text/html; charset=utf-8", true),
        Some("js") => ("text/javascript; charset=utf-8", false),
        Some("css") => ("text/css; charset=utf-8", false),
        Some("svg") => ("image/svg+xml", false),
        Some("woff2") => ("font/woff2", false),
        _ => ("application/octet-stream", false),
    };
    let mut headers: Vec<(_, Cow<_>)> = vec![
        ("Content-Type", kind.into()),
        ("X-Content-Type-Options", "nosniff".into()),
    ];
    if policy {
        let text = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";
        headers.push(("Content-Security-Policy", text.into()));
    }
    Ok(Reply {
        status: 200,
        headers,
        body: file.1.into(),
    })
}

fn token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("random bytes");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Takes as long for a wrong value as for the right one.
fn equal(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |sum, (a, b)| sum | (a ^ b)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(app: &App, method: &str, target: &str, origin: Option<&str>, cookie: Option<&str>) -> Reply {
        let (host, body) = (format!("127.0.0.1:{}", app.port), json!({ "token": app.bootstrap }));
        app.answer(&Request {
            method,
            target,
            host: Some(&host),
            origin,
            cookie,
            body: body.to_string().as_bytes(),
        })
    }

    #[test]
    fn lets_in_only_its_own_page() {
        let app = App::new(std::env::temp_dir().join("probe-engine-no-such-folder"), 1);
        let own = Some("http://127.0.0.1:1");
        assert_eq!(ask(&app, "GET", "/", None, None).status, 200);
        assert_eq!(ask(&app, "GET", "/none", None, None).status, 404);
        assert_eq!(ask(&app, "GET", "/api/v1/accounts", None, None).status, 401);
        assert_eq!(ask(&app, "GET", "/", Some("http://example.com"), None).status, 403);
        assert_eq!(ask(&app, "POST", "/api/v1/session", None, None).status, 403);
        let signed_in = ask(&app, "POST", "/api/v1/session", own, None);
        assert_eq!(signed_in.status, 200);
        let cookie = signed_in.headers.iter().find(|(name, _)| *name == "Set-Cookie").unwrap();
        let cookie = cookie.1.split(';').next();
        assert_eq!(ask(&app, "GET", "/api/v1/accounts", None, cookie).status, 200);
        assert_eq!(ask(&app, "GET", "/api/v1/accounts/usage", None, cookie).status, 200);
    }
}
