//! HTTP/1.1 for one window: a thread per connection, blocking. A window has a handful of
//! connections and nobody else gets an answer, so there is nothing for an async runtime to win.

use std::{
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::Duration,
};

use crate::access::{Access, Reply, Request, MOST_BODY};

/// The largest start of a request, its headers included.
const MOST_HEAD: usize = 16 * 1024;
/// The page is told to use a quiet connection for less long than this (`Keep-Alive` in `send`).
const QUIET: Duration = Duration::from_secs(10);
/// Enough for every connection; only what one touches is really taken.
const STACK: usize = 256 * 1024;

pub fn serve(listener: &TcpListener, access: Access) {
    let access = Arc::new(access);
    for stream in listener.incoming().flatten() {
        let access = access.clone();
        // No thread for it, or a connection that breaks: that concerns nobody else.
        let _ = thread::Builder::new()
            .stack_size(STACK)
            .spawn(move || connection(stream, &access));
    }
}

/// Answers the requests of one connection in turn, until one side ends it.
fn connection(mut stream: TcpStream, access: &Access) -> io::Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(QUIET))?;
    let mut got = Vec::with_capacity(2048);
    while let Some(head) = read_head(&mut stream, &mut got)? {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut parsed = httparse::Request::new(&mut headers);
        parsed.parse(&got[..head]).map_err(io::Error::other)?;
        let header = |name| only(parsed.headers, name);
        // The page always says how long a body is.
        if header("transfer-encoding")?.is_some() {
            return Err(io::Error::other("a body of unknown length"));
        }
        let length = header("content-length")?
            .map_or(Ok(0), str::parse)
            .map_err(io::Error::other)?;

        let body = read_body(&mut stream, &got[head..], length)?;
        let method = parsed.method.unwrap_or_default();
        let reply = access.answer(&Request {
            method,
            target: parsed.path.unwrap_or_default(),
            host: header("host")?,
            origin: header("origin")?,
            cookie: header("cookie")?,
            content_type: header("content-type")?,
            body: body.as_deref(),
        });
        send(&mut stream, &reply, method != "HEAD")?;
        let last = header("connection")?.is_some_and(|it| it.eq_ignore_ascii_case("close"));
        if last || parsed.version == Some(0) {
            break;
        }
        got.drain(..got.len().min(head + length));
    }
    Ok(())
}

/// Reads until the headers are there; how long they are, or `None` when the other side has ended.
fn read_head(stream: &mut TcpStream, got: &mut Vec<u8>) -> io::Result<Option<usize>> {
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

/// The body, of which `start` came with the headers. One over the limit is read to its end and not
/// kept: only then does the other side read the answer.
fn read_body(stream: &mut TcpStream, start: &[u8], length: usize) -> io::Result<Option<Vec<u8>>> {
    let start = &start[..start.len().min(length)];
    let mut rest = stream.take((length - start.len()) as u64);
    if length > MOST_BODY {
        io::copy(&mut rest, &mut io::sink())?;
        return Ok(None);
    }
    let mut body = start.to_vec();
    rest.read_to_end(&mut body)?;
    if body.len() < length {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(Some(body))
}

fn send(stream: &mut TcpStream, reply: &Reply, with_body: bool) -> io::Result<()> {
    let body = reply.body.to_string();
    let mut answer = format!(
        "HTTP/1.1 {} \r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\
         Keep-Alive: timeout=5\r\nContent-Length: {}\r\n",
        reply.status,
        body.len()
    );
    if let Some(cookie) = &reply.cookie {
        answer += &format!("Set-Cookie: {cookie}\r\n");
    }
    answer += "\r\n";
    if with_body {
        answer += &body;
    }
    stream.write_all(answer.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything the server sends back for these bytes on one connection.
    fn exchange(sent: impl Fn(u16) -> Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || serve(&listener, Access::new(port)));
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(&sent(port)).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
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
                 HEAD / HTTP/1.1\r\n{own}\r\n\
                 GET / HTTP/1.1\r\n{own}Connection: close\r\n\r\n",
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
