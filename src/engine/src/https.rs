//! Asking a service over HTTPS (ADR-055): one question, one answer, and no connection that stays.

use std::{
    fs, io,
    time::{Duration, Instant},
};

use ureq::{
    config::RedirectAuthHeaders,
    http::Request,
    tls::{parse_pem, PemItem, RootCerts, TlsConfig, TlsProvider},
    Agent, Error, Proxy, ProxyProtocol,
};

use crate::programs::variable;

/// What the service said, also when that is a refusal.
#[derive(Debug)]
pub struct Answer {
    pub status: u16,
    /// Its header `retry-after`.
    pub retry_after: Option<String>,
    /// Its header `location`: where a redirect leads that was not followed.
    pub location: Option<String>,
    pub body: Vec<u8>,
}

/// Sends `json` with POST, or asks with GET when there is none. An error means that no whole answer
/// came within `limit`, which counts from the name of the computer to the last byte; the service may
/// have got the question all the same.
pub fn ask(
    url: &str,
    headers: &[(&str, &str)],
    json: Option<&str>,
    limit: Duration,
) -> io::Result<Answer> {
    with_settings(url, |url, more_roots, proxy| {
        ask_by(url, headers, json, limit, more_roots, proxy)
    })
}

/// As `ask` with GET and no headers, but a redirect is the answer: nothing goes where it leads.
pub fn ask_once(url: &str, limit: Duration) -> io::Result<Answer> {
    with_settings(url, |url, more_roots, proxy| {
        ask_through(0, url, &[], None, limit, more_roots, proxy)
    })
}

/// Hands on what this computer says: the certificates that count beside those of the system, and the
/// proxy.
fn with_settings(
    url: &str,
    ask: impl FnOnce(&str, &[u8], Option<Proxy>) -> Result<Answer, Error>,
) -> io::Result<Answer> {
    #[cfg(feature = "stand-ins")]
    let url = &crate::stand_ins::address(url)?;
    let more_roots = variable("NODE_EXTRA_CA_CERTS").map(fs::read);
    let more_roots = more_roots.and_then(Result::ok).unwrap_or_default();
    proxy(|name| variable(name)?.into_string().ok())
        .and_then(|proxy| ask(url, &more_roots, proxy))
        .map_err(Error::into_io)
}

/// The proxy that the variables of the environment name, when Node is told to look at them. Not by
/// `Proxy::try_from_env`: that takes `ALL_PROXY` before the ones Node reads, and goes past a proxy that
/// it does not know how to ask.
fn proxy(variable: impl Fn(&str) -> Option<String>) -> Result<Option<Proxy>, Error> {
    if variable("NODE_USE_ENV_PROXY").as_deref() != Some("1") {
        return Ok(None);
    }
    let names = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"];
    let Some(named) = names.into_iter().find_map(&variable) else {
        return Ok(None);
    };
    let named = Proxy::new(&named)?;
    if !matches!(named.protocol(), ProxyProtocol::Http | ProxyProtocol::Https) {
        return Err(Error::InvalidProxyUrl);
    }
    let mut proxy = Proxy::builder(named.protocol())
        .host(named.host())
        .port(named.port());
    if let Some(name) = named.username() {
        proxy = proxy.username(name);
    }
    if let Some(password) = named.password() {
        proxy = proxy.password(password);
    }
    let not_for = variable("no_proxy").or_else(|| variable("NO_PROXY"));
    for host in not_for.unwrap_or_default().split([',', ' ']) {
        proxy = proxy.no_proxy(host);
    }
    proxy.build().map(Some)
}

/// `more_roots`: certificates in PEM that are trusted beside those of the system.
fn ask_by(
    url: &str,
    headers: &[(&str, &str)],
    json: Option<&str>,
    limit: Duration,
    more_roots: &[u8],
    proxy: Option<Proxy>,
) -> Result<Answer, Error> {
    // As `fetch`, but for a POST: what holds a login goes to the address it is for and no other.
    let redirects = if json.is_some() { 0 } else { 20 };
    ask_through(redirects, url, headers, json, limit, more_roots, proxy)
}

/// `redirects`: how many are followed.
fn ask_through(
    redirects: u32,
    url: &str,
    headers: &[(&str, &str)],
    json: Option<&str>,
    limit: Duration,
    more_roots: &[u8],
    proxy: Option<Proxy>,
) -> Result<Answer, Error> {
    let until = Instant::now() + limit;
    let ask = |roots| {
        let tls = TlsConfig::builder()
            .provider(TlsProvider::NativeTls)
            .root_certs(roots)
            .build();
        let agent: Agent = Agent::config_builder()
            .tls_config(tls)
            .timeout_global(Some(until.saturating_duration_since(Instant::now())))
            .http_status_as_error(false)
            .max_redirects(redirects)
            .redirect_auth_headers(RedirectAuthHeaders::SameHost)
            .proxy(proxy.clone())
            .max_idle_connections(0)
            // What the services have seen of this app so far.
            .user_agent("node")
            .build()
            .into();
        let mut request = Request::builder().uri(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let mut answer = match json {
            Some(json) => agent.run(
                request
                    .method("POST")
                    .header("Content-Type", "application/json")
                    .body(json)?,
            ),
            None => agent.run(request.body(())?),
        }?;
        let header = |name| Some(answer.headers().get(name)?.to_str().ok()?.to_owned());
        Ok(Answer {
            status: answer.status().as_u16(),
            retry_after: header("retry-after"),
            location: header("location"),
            body: answer.body_mut().read_to_vec()?,
        })
    };
    let answer = ask(RootCerts::PlatformVerifier);
    // This error comes before anything was sent to that address, and a POST goes to one address only:
    // a refresh token is not sent twice.
    let Err(Error::NativeTls(_)) = answer else {
        return answer;
    };
    let more: Vec<_> = parse_pem(more_roots)
        .filter_map(|it| match it {
            Ok(PemItem::Certificate(root)) => Some(root),
            _ => None,
        })
        .collect();
    match more.is_empty() {
        true => answer,
        false => ask(RootCerts::new_with_certs(&more)),
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        process::{Child, Command, Stdio},
        sync::mpsc,
        thread,
    };

    use super::*;

    const LONG: Duration = Duration::from_secs(20);

    /// Something on this computer that gives these answers, one for each connection, and what it was
    /// asked. An answer that ends with `…` never ends.
    fn service(answers: Vec<String>) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (say, asked) = mpsc::channel();
        thread::spawn(move || {
            let mut unended = Vec::new();
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut question = Vec::new();
                let mut part = [0; 1024];
                loop {
                    let count = stream.read(&mut part).unwrap();
                    question.extend_from_slice(&part[..count]);
                    let text = String::from_utf8_lossy(&question).to_lowercase();
                    let Some((head, body)) = text.split_once("\r\n\r\n") else {
                        continue;
                    };
                    let length = head.split("content-length: ").nth(1);
                    let length = length.map_or(0, |it| it.lines().next().unwrap().parse().unwrap());
                    if body.len() >= length {
                        break;
                    }
                }
                say.send(String::from_utf8(question).unwrap()).unwrap();
                let whole = answer.trim_end_matches('…');
                stream.write_all(whole.as_bytes()).unwrap();
                if whole != answer {
                    unended.push(stream);
                }
            }
            thread::sleep(if unended.is_empty() {
                Duration::ZERO
            } else {
                LONG
            });
        });
        (address, asked)
    }

    fn answer(status: &str, headers: &str, body: &str) -> String {
        let length = body.len();
        format!("HTTP/1.1 {status}\r\n{headers}Content-Length: {length}\r\n\r\n{body}")
    }

    fn plainly(
        url: &str,
        headers: &[(&str, &str)],
        json: Option<&str>,
        limit: Duration,
    ) -> Result<Answer, Error> {
        ask_by(url, headers, json, limit, &[], None)
    }

    #[test]
    fn a_question_goes_out_as_given_and_a_refusal_is_an_answer() {
        let refusal = answer("429 Too Many Requests", "Retry-After: 30\r\n", "wait");
        let (url, asked) = service(vec![refusal, answer("200 OK", "", "{}")]);
        let headers = [("Authorization", "Bearer invented")];
        let refused = plainly(&format!("{url}/usage"), &headers, None, LONG).unwrap();
        assert_eq!(refused.status, 429);
        assert_eq!(refused.retry_after.as_deref(), Some("30"));
        assert_eq!(refused.body, b"wait");
        let question = asked.recv().unwrap();
        assert!(question.starts_with("GET /usage HTTP/1.1\r\n"));
        let question = question.to_lowercase();
        assert!(question.contains("\r\nauthorization: bearer invented\r\n"));
        assert!(question.contains("\r\nuser-agent: node\r\n"));

        let headers = [("User-Agent", "codex_cli_rs")];
        let done = plainly(&url, &headers, Some(r#"{"a":"한글"}"#), LONG).unwrap();
        assert_eq!((done.status, done.retry_after), (200, None));
        let question = asked.recv().unwrap();
        assert!(question.starts_with("POST / HTTP/1.1\r\n"));
        assert!(question.ends_with("\r\n\r\n{\"a\":\"한글\"}"));
        let question = question.to_lowercase();
        assert_eq!(question.matches("content-type: ").count(), 1);
        assert!(question.contains("\r\ncontent-type: application/json\r\n"));
        assert!(question.contains("\r\nuser-agent: codex_cli_rs\r\n"));
        assert!(!question.contains("node"));
    }

    #[test]
    fn a_login_is_sent_on_to_no_other_address() {
        let headers = [("Authorization", "Bearer invented")];
        for status in ["302 Found", "307 Temporary Redirect"] {
            let (other, asked_other) = service(vec![answer("200 OK", "", "there")]);
            // The same computer by another name.
            let location = format!("Location: {}\r\n", other.replace("127.0.0.1", "localhost"));
            let moved = answer(status, &location, "");
            let (url, _asked) = service(vec![moved.clone(), moved]);
            let not_followed = plainly(&url, &headers, Some("{}"), LONG).unwrap();
            assert_eq!(not_followed.status.to_string(), status[..3]);
            assert!(asked_other.try_recv().is_err());
            assert_eq!(plainly(&url, &headers, None, LONG).unwrap().body, b"there");
            let question = asked_other.recv().unwrap().to_lowercase();
            assert!(!question.contains("invented"), "{question}");
        }
    }

    #[test]
    fn a_redirect_can_be_the_answer() {
        let (other, asked_other) = service(vec![answer("200 OK", "", "there")]);
        let moved = answer("302 Found", &format!("Location: {other}/new\r\n"), "");
        let (url, _asked) = service(vec![moved]);
        let given_back = ask_through(0, &url, &[], None, LONG, &[], None).unwrap();
        assert_eq!(given_back.status, 302);
        assert_eq!(given_back.location, Some(other + "/new"));
        assert!(asked_other.try_recv().is_err());
    }

    #[test]
    fn the_time_limit_is_for_the_whole_answer() {
        let slow = "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nbegun…";
        for unended in [slow, "…"] {
            let (url, _asked) = service(vec![unended.to_owned()]);
            let started = Instant::now();
            assert!(plainly(&url, &[], None, Duration::from_millis(700)).is_err());
            assert!(started.elapsed() < Duration::from_secs(5));
        }
    }

    #[test]
    fn a_proxy_is_asked_in_place_of_the_service() {
        let (url, asked) = service(vec![answer("200 OK", "", "by the proxy")]);
        let proxy = Proxy::new(&url).unwrap();
        // Refused, because this is no real proxy; what counts is whom it asked for what.
        let _ = ask_by(
            "https://service.invalid/usage",
            &[("Authorization", "Bearer invented")],
            None,
            LONG,
            &[],
            Some(proxy),
        );
        let question = asked.recv().unwrap();
        assert!(question.starts_with("CONNECT service.invalid:443 "));
        assert!(!question.contains("invented"));
    }

    #[test]
    fn the_proxy_is_the_one_that_node_would_ask() {
        let named = |given: &[(&str, &str)]| {
            proxy(|name| Some(given.iter().find(|(it, _)| *it == name)?.1.to_owned()))
        };
        let (looks, https) = (("NODE_USE_ENV_PROXY", "1"), "http://a%40b:c@proxy:8080");
        assert!(named(&[("HTTPS_PROXY", https)]).unwrap().is_none());
        assert!(named(&[looks, ("ALL_PROXY", https)]).unwrap().is_none());
        let all = ("ALL_PROXY", "socks5://other:1080");
        let not_for = ("NO_PROXY", "127.0.0.1, localhost,.example");
        let own = named(&[looks, all, ("HTTPS_PROXY", https), not_for]);
        let own = own.unwrap().unwrap();
        assert_eq!((own.host(), own.port()), ("proxy", 8080));
        let same = Proxy::new(https).unwrap();
        assert_eq!(own.username(), same.username());
        assert_eq!(own.password(), same.password());
        let skips = |url: &str| own.is_no_proxy(&url.parse().unwrap());
        assert!(skips("http://127.0.0.1:9/") && skips("https://a.example/"));
        assert!(!skips("https://service.invalid/"));
        // Never past it.
        assert!(named(&[looks, ("HTTPS_PROXY", "socks5://other:1080")]).is_err());
        assert!(named(&[looks, ("HTTPS_PROXY", "http://")]).is_err());
    }

    /// As a company's proxy: it answers with a certificate that this computer does not know.
    #[test]
    fn a_certificate_counts_once_it_is_named_and_gets_nothing_before() {
        struct Service(Child);
        impl Drop for Service {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let script = "../../tests/helpers/engine/https-service.mjs";
        let mut service = Command::new("node");
        let service = service.arg(script).stdin(Stdio::piped());
        let mut service = Service(service.stdout(Stdio::piped()).spawn().unwrap());
        let mut lines = BufReader::new(service.0.stdout.take().unwrap()).lines();
        let url = lines.next().unwrap().unwrap();
        let mut root = Vec::new();
        for line in lines.by_ref().map(Result::unwrap) {
            root.extend_from_slice(format!("{line}\n").as_bytes());
            if line.starts_with("-----END") {
                break;
            }
        }
        let json = Some("{}");
        let unknown = plainly(&url, &[], json, LONG).unwrap_err();
        assert!(matches!(unknown, Error::NativeTls(_)), "{unknown}");
        let known = ask_by(&url, &[], json, LONG, &root, None).unwrap();
        // It counts the questions that reached it.
        assert_eq!((known.status, &known.body[..]), (200, &b"1"[..]));
        // A name that is not in the certificate stays refused.
        let elsewhere = url.replace("localhost", "127.0.0.1");
        assert!(ask_by(&elsewhere, &[], json, LONG, &root, None).is_err());
    }
}
