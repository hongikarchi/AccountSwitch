//! HTTP/1.1 for one window: a thread per connection, blocking. A window has a handful of
//! connections and nobody else gets an answer, so there is nothing for an async runtime to win.

use std::{
    borrow::Cow,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::Duration,
};

use crate::{
    access::{Access, Body, Reply, Request},
    json,
};

/// The largest start of a request, its headers included.
const MOST_HEAD: usize = 16 * 1024;
/// The page is told to use a quiet connection for less long than this (`Keep-Alive` in `send`).
const QUIET: Duration = Duration::from_secs(10);
/// Address space for every connection; only what one touches is really taken.
/// The deepest JSON that serde reads takes about a third of it in a debug build.
const STACK: usize = 1024 * 1024;
const JSON_HEADERS: &str =
    "Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n";

pub fn serve(listener: &TcpListener, access: Access) {
    let access = Arc::new(access);
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            // Such as no file handles left: that passes, and trying at once would only burn time.
            thread::sleep(Duration::from_millis(100));
            continue;
        };
        let access = access.clone();
        // No thread for it, or a connection that breaks: that concerns nobody else.
        let _ = thread::Builder::new()
            .stack_size(STACK)
            .spawn(move || connection(stream, &access));
    }
}

/// Answers the requests of one connection in turn, until one side ends it.
fn connection(stream: TcpStream, access: &Access) -> io::Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(QUIET))?;
    let mut got = Vec::with_capacity(2048);
    while let Some(head) = read_head(&stream, &mut got)? {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut parsed = httparse::Request::new(&mut headers);
        parsed.parse(&got[..head]).map_err(io::Error::other)?;
        let header = |name| only(parsed.headers, name);
        // The page always says how long a body is.
        if header("transfer-encoding")?.is_some() {
            return Err(io::Error::other("a body of unknown length"));
        }
        let length: usize = header("content-length")?
            .map_or(Ok(0), str::parse)
            .map_err(io::Error::other)?;
        // The part of the body that came with the headers, then the rest.
        let came = length.min(got.len() - head);
        let mut body = got[head..head + came].chain((&stream).take((length - came) as u64));

        let method = parsed.method.unwrap_or_default();
        let request = Request {
            method,
            target: parsed.path.unwrap_or_default(),
            host: header("host")?,
            origin: header("origin")?,
            cookie: header("cookie")?,
            content_type: header("content-type")?,
            length,
        };
        let reply = access.answer(&request, &mut body);
        send(&stream, &reply, method != "HEAD")?;
        // What the answer did not need: the next request comes after it.
        io::copy(&mut body, &mut io::sink())?;
        let last = header("connection")?.is_some_and(|it| it.eq_ignore_ascii_case("close"));
        if last || parsed.version == Some(0) {
            break;
        }
        got.drain(..head + came);
    }
    Ok(())
}

/// Reads until the headers are there; how long they are, or `None` when the other side has ended.
fn read_head(mut stream: &TcpStream, got: &mut Vec<u8>) -> io::Result<Option<usize>> {
    loop {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let parsed = httparse::Request::new(&mut headers)
            .parse(got)
            .map_err(io::Error::other)?;
        if let httparse::Status::Complete(head) = parsed {
            return Ok(Some(head));
        }
        if got.len() > MOST_HEAD {
            return Err(io::Error::other("headers without an end"));
        }
        let mut part = [0; 4096];
        let count = stream.read(&mut part)?;
        if count == 0 {
            return Ok(None);
        }
        got.extend_from_slice(&part[..count]);
    }
}

/// The one value of this header. Two of a kind, or one that is no text, is nothing a browser sends.
fn only<'a>(headers: &[httparse::Header<'a>], name: &str) -> io::Result<Option<&'a str>> {
    let mut found = headers
        .iter()
        .filter(|header| header.name.eq_ignore_ascii_case(name));
    let first = found.next().map(|header| std::str::from_utf8(header.value));
    if found.next().is_some() {
        return Err(io::Error::other("a header twice"));
    }
    first.transpose().map_err(io::Error::other)
}

fn send(mut stream: &TcpStream, reply: &Reply, with_body: bool) -> io::Result<()> {
    let (headers, body): (&str, Cow<[u8]>) = match &reply.body {
        Body::Json(value) => (JSON_HEADERS, json::compact(value).into_bytes().into()),
        Body::File(file) => (&file.headers, file.content.into()),
    };
    let mut answer = format!(
        "HTTP/1.1 {} \r\n{headers}Keep-Alive: timeout=5\r\nContent-Length: {}\r\n",
        reply.status,
        body.len()
    );
    if let Some(cookie) = &reply.cookie {
        answer += &format!("Set-Cookie: {cookie}\r\n");
    }
    answer += "\r\n";
    // The two in one, so that a short answer is one packet.
    let mut answer = answer.into_bytes();
    if with_body {
        answer.extend_from_slice(&body);
    }
    stream.write_all(&answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::MOST_BODY;

    /// A connection to a server of its own that was sent these bytes.
    fn connected(sent: impl Fn(u16) -> Vec<u8>) -> TcpStream {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || serve(&listener, Access::new(port)));
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(&sent(port)).unwrap();
        stream
    }

    /// Everything the server sends back for them.
    fn exchange(sent: impl Fn(u16) -> Vec<u8>) -> String {
        let mut answer = String::new();
        connected(sent).read_to_string(&mut answer).unwrap();
        answer
    }

    /// The statuses of all the answers in it.
    fn statuses(answer: &str) -> Vec<&str> {
        answer
            .split("HTTP/1.1 ")
            .skip(1)
            .map(|one| &one[..3])
            .collect()
    }

    #[test]
    fn a_connection_carries_one_request_after_the_other() {
        let answer = exchange(|port| {
            let own = format!("Host: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n");
            let large = "x".repeat(MOST_BODY + 1);
            let post = "POST /api/v1/session HTTP/1.1\r\nContent-Type: application/json\r\n";
            format!(
                "{post}{own}Content-Length: 2\r\n\r\n{{}}\
                 {post}{own}Content-Length: {}\r\n\r\n{large}\
                 GET /api/v1/accounts HTTP/1.1\r\nHost: elsewhere\r\n\r\n\
                 HEAD /nothing HTTP/1.1\r\n{own}\r\n\
                 GET /nothing HTTP/1.1\r\n{own}Connection: close\r\n\r\n",
                large.len()
            )
            .into_bytes()
        });
        assert_eq!(statuses(&answer), ["401", "413", "403", "404", "404"]);
        assert_eq!(
            answer.matches("{\"code\":\"NOT_FOUND\"}").count(),
            1,
            "HEAD has no body"
        );
    }

    /// Such as from a file of the CLIs, where JavaScript cut a name in the middle.
    #[test]
    fn half_a_character_goes_out_as_it_came_in() {
        let text = r#"{"name":"\ud83d","number":1.0}"#;
        let reply = Reply {
            status: 200,
            cookie: None,
            body: Body::Json(json::parse(text.as_bytes()).unwrap()),
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        send(&listener.accept().unwrap().0, &reply, true).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.ends_with(text), "{answer}");
    }

    #[test]
    fn a_refused_request_is_answered_before_its_body_comes() {
        for length in [5, usize::MAX] {
            let request = format!(
                "POST /api/v1/session HTTP/1.1\r\nHost: elsewhere\r\nConnection: close\r\n\
                 Content-Length: {length}\r\n\r\n"
            );
            let mut stream = connected(|_| request.clone().into_bytes());
            let mut answer = [0; 12];
            stream.read_exact(&mut answer).unwrap();
            assert_eq!(&answer, b"HTTP/1.1 403");
        }
    }

    #[test]
    fn the_deepest_body_does_not_end_the_engine() {
        for deep in ["[".repeat(MOST_BODY), "[{\"a\":".repeat(MOST_BODY / 6)] {
            let answer = exchange(|port| {
                format!(
                    "POST /api/v1/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
                     Origin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\n\
                     Connection: close\r\nContent-Length: {}\r\n\r\n{deep}",
                    deep.len()
                )
                .into_bytes()
            });
            assert_eq!(statuses(&answer), ["400"]);
        }
    }

    #[test]
    fn what_no_browser_sends_gets_no_answer() {
        for wrong in [
            "Host: 127.0.0.1:1\r\nOrigin: a\r\nOrigin: b\r\n",
            "Content-Length: 1\r\nContent-Length: 1\r\n",
            "Content-Length: -1\r\n",
            "Transfer-Encoding: chunked\r\n",
        ] {
            let request = format!("POST /api/v1/session HTTP/1.1\r\n{wrong}\r\n");
            assert_eq!(exchange(|_| request.clone().into_bytes()), "", "{wrong}");
        }
    }
}
