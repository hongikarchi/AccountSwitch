//! The small server: a thread per connection, blocking. A window has a handful of connections and
//! nobody else may ask, so there is nothing for an async runtime to win.

use std::{
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    time::Duration,
};

use crate::app::{App, Reply, Request, MOST};

const MOST_HEAD: usize = 16 * 1024;

pub fn serve(listener: TcpListener, app: Arc<App>) -> io::Result<()> {
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let app = app.clone();
        crate::start(move || {
            // A connection that breaks concerns nobody else.
            let _ = connection(stream, &app);
        });
    }
    Ok(())
}

fn connection(mut stream: TcpStream, app: &App) -> io::Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut got: Vec<u8> = Vec::with_capacity(2048);
    loop {
        let (used, reply) = loop {
            let mut headers = [httparse::EMPTY_HEADER; 64];
            let mut request = httparse::Request::new(&mut headers);
            let parsed = request.parse(&got).map_err(io::Error::other)?;
            let httparse::Status::Complete(head) = parsed else {
                if got.len() > MOST_HEAD || !more(&mut stream, &mut got)? {
                    return Ok(());
                }
                continue;
            };
            let header = |name: &str| {
                let found = request.headers.iter().find(|h| h.name.eq_ignore_ascii_case(name));
                found.and_then(|h| std::str::from_utf8(h.value).ok())
            };
            let length: usize = match header("content-length").map(str::parse) {
                Some(length) => length.map_err(io::Error::other)?,
                None => 0,
            };
            if length > MOST || header("transfer-encoding").is_some() {
                return Ok(());
            }
            let end = head + length;
            if got.len() < end {
                if !more(&mut stream, &mut got)? {
                    return Ok(());
                }
                continue;
            }
            let reply = app.answer(&Request {
                method: request.method.unwrap_or(""),
                target: request.path.unwrap_or(""),
                host: header("host"),
                origin: header("origin"),
                cookie: header("cookie"),
                body: &got[head..end],
            });
            break (end, reply);
        };
        got.drain(..used);
        send(&mut stream, &reply)?;
    }
}

/// Reads what there is; false when the other end has closed.
fn more(stream: &mut TcpStream, got: &mut Vec<u8>) -> io::Result<bool> {
    let mut part = [0; 4096];
    let count = stream.read(&mut part)?;
    got.extend_from_slice(&part[..count]);
    Ok(count > 0)
}

fn send(stream: &mut TcpStream, reply: &Reply) -> io::Result<()> {
    let mut head = Vec::with_capacity(512);
    write!(head, "HTTP/1.1 {} -\r\n", reply.status)?;
    for (name, value) in &reply.headers {
        write!(head, "{name}: {value}\r\n")?;
    }
    write!(head, "Content-Length: {}\r\n\r\n", reply.body.len())?;
    stream.write_all(&head)?;
    stream.write_all(&reply.body)
}
