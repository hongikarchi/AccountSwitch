//! Whether the app already runs on this data folder (SPEC 2.5, ADR-043).

use std::{
    fs,
    io::{Error, ErrorKind},
    net::{SocketAddr, TcpStream},
    path::Path,
    process::Command,
    time::Duration,
};

use serde_json::Value;

use crate::{
    native::is_own_process,
    programs::of_windows,
    running::{of_system, run},
};

const LIMIT: Duration = Duration::from_secs(5);
/// netstat lists every connection of the computer.
const MOST_OUTPUT: usize = 64 * 1024 * 1024;

/// The address, token included, of the running app, from the file it leaves at each start. After a
/// crash the file stays, and another program can get the port or the process number: `None` unless
/// that process is this user's and is the one listening. An error when the system does not say who
/// listens and something does.
pub fn running_app(launch_file: &Path) -> Result<Option<String>, Error> {
    let Some((url, id)) = fs::read(launch_file).ok().and_then(|text| launched(&text)) else {
        return Ok(None);
    };
    let Some(port) = port_of(&url).filter(|_| is_own_process(id)) else {
        return Ok(None);
    };
    match listening(id, port) {
        Ok(listens) => Ok(listens.then_some(url)),
        Err(_) if refuses(port) => Ok(None),
        Err(error) => Err(error),
    }
}

/// The address and the process that `launch.json` names.
fn launched(text: &[u8]) -> Option<(String, u32)> {
    let launch: Value = serde_json::from_slice(text).ok()?;
    let id = u32::try_from(launch["pid"].as_u64()?).ok()?;
    (id > 0).then_some((launch["url"].as_str()?.to_owned(), id))
}

/// Exactly what the app writes, `http://127.0.0.1:<port>/#<token>`, and nothing like it.
fn port_of(url: &str) -> Option<u16> {
    let (port, token) = url.strip_prefix("http://127.0.0.1:")?.split_once("/#")?;
    let of_a_token = |it: u8| it.is_ascii_alphanumeric() || b"-_".contains(&it);
    let digits = port.bytes().all(|it| it.is_ascii_digit()) && port.len() <= 5;
    let port = port.parse().ok().filter(|port| *port > 0)?;
    (digits && !token.is_empty() && token.bytes().all(of_a_token)).then_some(port)
}

/// Whether that process listens on the port of 127.0.0.1, asked of the system.
fn listening(id: u32, port: u16) -> Result<bool, Error> {
    let mut command;
    if cfg!(windows) {
        command = of_system(&of_windows("netstat.exe"));
        command.args(["-ano", "-p", "TCP"]);
        let lines = answer(&mut command, &[0])?;
        return Ok(lines.lines().any(|line| is_listener(line, id, port)));
    }
    command = of_system(Path::new("/usr/sbin/lsof"));
    command.args(["-nP", "-a", "-p", &id.to_string()]);
    command.arg(format!("-iTCP@127.0.0.1:{port}"));
    command.args(["-sTCP:LISTEN", "-t"]);
    // It ends with 1 when it finds nothing.
    let lines = answer(&mut command, &[0, 1])?;
    Ok(lines.lines().any(|line| line == id.to_string()))
}

fn answer(command: &mut Command, good: &[i32]) -> Result<String, Error> {
    let ended = run(command, LIMIT, MOST_OUTPUT)?;
    match ended.code {
        Some(code) if good.contains(&code) => Ok(ended.output),
        _ => Err(Error::new(ErrorKind::TimedOut, "no answer who listens")),
    }
}

/// A line of netstat. Its word for the state is translated; a listener is the line with no other end.
fn is_listener(line: &str, id: u32, port: u16) -> bool {
    let words: Vec<_> = line.split_whitespace().collect();
    let here = format!("127.0.0.1:{port}");
    matches!(words[..], ["TCP", own, "0.0.0.0:0", .., last] if own == here && last == id.to_string())
}

/// Whether nothing listens there. Sends nothing.
fn refuses(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), LIMIT)
        .is_err_and(|error| error.kind() == ErrorKind::ConnectionRefused)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_own_address_counts() {
        assert_eq!(port_of("http://127.0.0.1:47931/#token_-1"), Some(47931));
        for other in [
            "http://localhost:47931/#token",
            "https://127.0.0.1:47931/#token",
            "http://127.0.0.1:47931/",
            "http://127.0.0.1:47931/#",
            "http://127.0.0.1:47931/#to/ken",
            "http://127.0.0.1:47931/x#token",
            "http://127.0.0.1:47931@example.com/#token",
            "http://127.0.0.1:99999/#token",
            "http://127.0.0.1:+80/#token",
            "http://127.0.0.1:000080/#token",
            "http://127.0.0.1:0/#token",
            "http://127.0.0.1:/#token",
        ] {
            assert_eq!(port_of(other), None, "{other}");
        }
    }

    #[test]
    fn a_file_that_names_no_process_names_no_app() {
        let url = "http://127.0.0.1:1/#x";
        let named = format!("{{\"url\":\"{url}\",\"pid\":7}}");
        assert_eq!(launched(named.as_bytes()), Some((url.to_owned(), 7)));
        for other in ["", "null", "[]", "7"] {
            assert_eq!(launched(other.as_bytes()), None, "{other}");
        }
        for id in ["0", "-1", "1.5", "\"7\"", "null", "99999999999"] {
            let other = named.replace(":7}", &format!(":{id}}}"));
            assert_eq!(launched(other.as_bytes()), None, "{other}");
        }
    }

    #[test]
    fn a_listener_is_the_line_of_that_process_with_no_other_end() {
        let line = "  TCP    127.0.0.1:4000         0.0.0.0:0              LISTENING       77";
        assert!(is_listener(line, 77, 4000));
        assert!(is_listener(
            &line.replace("LISTENING", "수신 대기"),
            77,
            4000
        ));
        assert!(!is_listener(line, 7, 4000));
        assert!(!is_listener(line, 77, 400));
        for (from, to) in [
            ("127.0.0.1:4000", "0.0.0.0:4000"),
            ("0.0.0.0:0", "127.0.0.1:50000"),
            ("TCP", "UDP"),
        ] {
            assert!(!is_listener(&line.replace(from, to), 77, 4000), "{to}");
        }
    }
}
