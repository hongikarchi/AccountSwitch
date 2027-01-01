//! Who may ask, looked at in this order: this address, this page, then the session that the token of
//! the launch link gives (SPEC 2.5).

use std::{
    io::Read,
    panic::{catch_unwind, AssertUnwindSafe},
};

use serde_json::{json, Value};

use crate::{
    page_files::{page_file, PageFile},
    routes,
};

/// The largest body a request may have.
pub const MOST_BODY: usize = 64 * 1024;

pub struct Request<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub host: Option<&'a str>,
    pub origin: Option<&'a str>,
    pub cookie: Option<&'a str>,
    pub content_type: Option<&'a str>,
    /// How long the body is.
    pub length: usize,
}

#[derive(Debug, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub cookie: Option<String>,
    pub body: Body,
}

#[derive(Debug, PartialEq)]
pub enum Body {
    Json(Value),
    /// A file of the page.
    File(PageFile),
}

impl Reply {
    fn with(status: u16, body: Body) -> Self {
        Self {
            status,
            cookie: None,
            body,
        }
    }
}

/// Why a request gets no answer: the status and the code that the page knows.
pub type Refused = (u16, &'static str);
const FORBIDDEN: Refused = (403, "FORBIDDEN");
const UNAUTHORIZED: Refused = (401, "UNAUTHORIZED");
pub const NOT_FOUND: Refused = (404, "NOT_FOUND");
pub const INVALID_INPUT: Refused = (400, "INVALID_INPUT");
pub const FAILED: Refused = (500, "INTERNAL_ERROR");

pub struct Access {
    authority: String,
    /// The name of the cookie is the port's, so that two engines do not take each other's.
    cookie_name: String,
    /// The token of the launch link.
    launch: String,
    /// What the cookie holds.
    session: String,
}

impl Access {
    pub fn new(port: u16) -> Self {
        Self {
            authority: format!("127.0.0.1:{port}"),
            cookie_name: format!("accountswitch_{port}"),
            launch: token(),
            session: token(),
        }
    }

    /// The link that signs the page in.
    pub fn launch_url(&self) -> String {
        format!("http://{}/#{}", self.authority, self.launch)
    }

    /// Reads `body` only for a request that it does not refuse without it.
    pub fn answer(&self, request: &Request, body: &mut dyn Read) -> Reply {
        // A mistake of the engine's own is an answer too, and not a connection that breaks. What it was
        // goes to the error output. A lock it held stays poisoned: nobody goes on with what is behind it
        // but those who say that it is whole.
        let answered = catch_unwind(AssertUnwindSafe(|| self.route(request, body)));
        let answered = answered.unwrap_or(Err(FAILED));
        answered.unwrap_or_else(|(status, code)| {
            Reply::with(status, Body::Json(json!({ "code": code })))
        })
    }

    fn route(&self, request: &Request, body: &mut dyn Read) -> Result<Reply, Refused> {
        // Only this address, never another site's page (DNS rebinding, cross-site requests).
        if request.host != Some(self.authority.as_str()) {
            return Err(FORBIDDEN);
        }
        let own_page = request
            .origin
            .map(|origin| origin.strip_prefix("http://") == Some(self.authority.as_str()));
        if own_page == Some(false) {
            return Err(FORBIDDEN);
        }
        let path = request.target.split('?').next().unwrap_or_default();
        // The page's files hold nothing of the user, and it needs them before it can sign in.
        if !path.starts_with("/api/") {
            let file = page_file(path).filter(|_| request.method == "GET");
            return Ok(Reply::with(200, Body::File(file.ok_or(NOT_FOUND)?)));
        }
        if request.method != "GET" && own_page.is_none() {
            return Err(FORBIDDEN);
        }
        if (request.method, path) == ("POST", "/api/v1/session") {
            return self.sign_in(&json_body(request, body)?);
        }
        if !self.signed_in(request.cookie.unwrap_or_default()) {
            return Err(UNAUTHORIZED);
        }
        let (status, answer) = routes::answer(request, body)?;
        Ok(Reply::with(status, Body::Json(answer)))
    }

    fn sign_in(&self, input: &Value) -> Result<Reply, Refused> {
        if !equal(input["token"].as_str().unwrap_or_default(), &self.launch) {
            return Err(UNAUTHORIZED);
        }
        Ok(Reply {
            status: 200,
            cookie: Some(format!(
                "{}={}; HttpOnly; SameSite=Strict; Path=/",
                self.cookie_name, self.session
            )),
            body: Body::Json(json!({ "authenticated": true })),
        })
    }

    fn signed_in(&self, cookies: &str) -> bool {
        cookies
            .split(';')
            .filter_map(|cookie| cookie.trim().split_once('='))
            .any(|(name, value)| name == self.cookie_name && equal(value, &self.session))
    }
}

/// What a request sends, as JSON.
pub fn json_body(request: &Request, body: &mut dyn Read) -> Result<Value, Refused> {
    let kind = request.content_type.unwrap_or_default();
    if !kind.starts_with("application/json") {
        return Err((400, "JSON_REQUIRED"));
    }
    if request.length > MOST_BODY {
        return Err((413, "INPUT_TOO_LARGE"));
    }
    let mut text = vec![0; request.length];
    body.read_exact(&mut text).map_err(|_| INVALID_INPUT)?;
    serde_json::from_slice(&text).map_err(|_| INVALID_INPUT)
}

/// 43 characters of 6 random bits each, which a link and a cookie can hold as they are.
pub fn token() -> String {
    const CHARACTERS: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut random = [0; 43];
    getrandom::fill(&mut random).expect("random numbers of the system");
    random
        .map(|byte| char::from(CHARACTERS[usize::from(byte % 64)]))
        .iter()
        .collect()
}

/// Takes as long for a wrong token as for the right one.
fn equal(given: &str, secret: &str) -> bool {
    given.len() == secret.len()
        && given
            .bytes()
            .zip(secret.bytes())
            .fold(0, |all, (a, b)| all | (a ^ b))
            == 0
}

#[cfg(test)]
mod tests {
    use std::io;

    use super::*;

    const GET: Request = Request {
        method: "GET",
        target: "/api/v1/nothing",
        host: Some("127.0.0.1:4000"),
        origin: None,
        cookie: None,
        content_type: None,
        length: 0,
    };

    /// The status and the code that a refused request gets.
    fn refused(access: &Access, request: &Request) -> (u16, String) {
        let reply = access.answer(request, &mut io::empty());
        assert_eq!(reply.cookie, None);
        let Body::Json(body) = reply.body else {
            panic!("not refused");
        };
        (reply.status, body["code"].as_str().unwrap().to_owned())
    }

    #[test]
    fn a_token_is_never_the_same_twice() {
        let (one, other) = (token(), token());
        assert_eq!((one.len(), other.len()), (43, 43));
        assert_ne!(one, other);
        assert!(equal(&one, &one.clone()));
        assert!(!equal(&one, &other));
        assert!(!equal(&one[..42], &one));
        assert!(!equal("", &one));
    }

    #[test]
    fn the_token_of_the_link_gives_the_cookie_that_signs_in() {
        let access = Access::new(4000);
        let link = access.launch_url();
        let token = link.strip_prefix("http://127.0.0.1:4000/#").unwrap();
        let body = json!({ "token": token }).to_string();
        let post = Request {
            method: "POST",
            target: "/api/v1/session",
            origin: Some("http://127.0.0.1:4000"),
            content_type: Some("application/json; charset=utf-8"),
            length: body.len(),
            ..GET
        };
        let reply = access.answer(&post, &mut body.as_bytes());
        assert_eq!(
            (reply.status, reply.body),
            (200, Body::Json(json!({ "authenticated": true })))
        );
        let set = reply.cookie.unwrap();
        let pair = set
            .strip_suffix("; HttpOnly; SameSite=Strict; Path=/")
            .unwrap();

        let others = format!("a=b; {pair}; accountswitch_4001=x");
        for (cookie, status) in [(pair, 404), (&others, 404), (&pair[..pair.len() - 1], 401)] {
            let request = Request {
                cookie: Some(cookie),
                ..GET
            };
            assert_eq!(refused(&access, &request).0, status, "{cookie}");
        }
        // The cookie of an engine on another port, though it holds the right value.
        let elsewhere = pair.replace("4000", "4001");
        assert_eq!(
            refused(
                &access,
                &Request {
                    cookie: Some(&elsewhere),
                    ..GET
                }
            )
            .0,
            401
        );
    }

    /// As a mistake in a part of the engine does.
    struct Panics;

    impl Read for Panics {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            panic!("on purpose, for a test")
        }
    }

    #[test]
    fn a_panic_is_answered_and_the_next_request_too() {
        let access = Access::new(4000);
        let post = Request {
            method: "POST",
            target: "/api/v1/session",
            origin: Some("http://127.0.0.1:4000"),
            content_type: Some("application/json"),
            length: 2,
            ..GET
        };
        let reply = access.answer(&post, &mut Panics);
        let failed = Reply::with(500, Body::Json(json!({ "code": "INTERNAL_ERROR" })));
        assert_eq!(reply, failed);
        let refused = access.answer(&post, &mut "{}".as_bytes());
        assert_eq!(refused.status, 401);
    }

    #[test]
    fn the_address_and_the_page_come_before_the_session() {
        let access = Access::new(4000);
        let origin = Some("http://127.0.0.1:4000");
        for (request, answer) in [
            (Request { host: None, ..GET }, FORBIDDEN),
            (
                Request {
                    host: Some("localhost:4000"),
                    ..GET
                },
                FORBIDDEN,
            ),
            (
                Request {
                    host: Some("127.0.0.1:4001"),
                    origin,
                    ..GET
                },
                FORBIDDEN,
            ),
            (
                Request {
                    origin: Some("https://127.0.0.1:4000"),
                    ..GET
                },
                FORBIDDEN,
            ),
            (
                Request {
                    origin: Some("null"),
                    ..GET
                },
                FORBIDDEN,
            ),
            (
                Request {
                    method: "POST",
                    ..GET
                },
                FORBIDDEN,
            ),
            (
                Request {
                    method: "POST",
                    origin,
                    ..GET
                },
                UNAUTHORIZED,
            ),
            (GET, UNAUTHORIZED),
            (
                Request {
                    target: "/nothing.js",
                    ..GET
                },
                NOT_FOUND,
            ),
            (
                Request {
                    method: "POST",
                    target: "/",
                    origin,
                    ..GET
                },
                NOT_FOUND,
            ),
        ] {
            assert_eq!(refused(&access, &request), (answer.0, answer.1.to_owned()));
        }
    }
}
