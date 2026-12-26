use std::{
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
};

/// A listener on a free port of 127.0.0.1, and that port.
pub fn bind() -> io::Result<(TcpListener, u16)> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    Ok((listener, port))
}

/// Answers every request with what `answer` makes of its path, one after another, for good.
pub fn serve(listener: TcpListener, mut answer: impl FnMut(&str) -> String) {
    for stream in listener.incoming().flatten() {
        // A caller that went away is not this program's fault.
        let _ = reply(stream, &mut answer);
    }
}

fn reply(mut stream: TcpStream, answer: &mut impl FnMut(&str) -> String) -> io::Result<()> {
    let mut request = Vec::new();
    let mut part = [0; 1024];
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        match stream.read(&mut part)? {
            0 => return Ok(()),
            length => request.extend_from_slice(&part[..length]),
        }
    }
    let head = String::from_utf8_lossy(&request);
    let text = answer(head.split(' ').nth(1).unwrap_or("/"));
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_with_the_path() {
        let (listener, port) = bind().unwrap();
        std::thread::spawn(move || serve(listener, |path| format!("got {path}")));
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .write_all(b"GET /here HTTP/1.1\r\nHost: x\r\n\r\n")
            .unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        assert!(reply.ends_with("\r\n\r\ngot /here"));
    }
}
