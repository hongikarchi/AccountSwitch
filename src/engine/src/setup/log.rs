//! The log of the setup (SPEC 3.4), as `install-log.ts`. Never a token and never an environment: that is
//! not logged at all, and every line goes through `redact`.

use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
};

use regex_lite::Regex;

use super::computer::data_folder;
use crate::{native::local_time, running::Ended};

/// The most that the page gets of it, in bytes.
const MOST: u64 = 64 * 1024;
/// The most of what a command printed that goes into it, in characters: its end.
const MOST_OF_OUTPUT: usize = 16 * 1024;

/// Today's file, and what time it is.
fn today() -> (PathBuf, String) {
    let now = local_time();
    #[cfg(feature = "stand-ins")]
    let now = super::stand_ins::local_time().unwrap_or(now);
    let (day, time) = now.split_once(' ').unwrap_or_default();
    let name = format!("setup-{day}.log");
    (data_folder().join("logs").join(name), time.to_owned())
}

/// Adds a line, without what a log must not have. One that cannot be written stops nothing.
pub fn line(text: &str) {
    let (file, time) = today();
    let line = format!("[{time}] {}\n", redact(text).trim_end());
    #[cfg(feature = "stand-ins")]
    if super::stand_ins::file("append", &[&file.to_string_lossy(), &line]).is_some() {
        return;
    }
    let _ = fs::create_dir_all(data_folder().join("logs"));
    let log = File::options().create(true).append(true).open(file);
    let _ = log.and_then(|mut it| it.write_all(line.as_bytes()));
}

/// Adds the line for a command that starts.
pub fn command(program: &str, arguments: &[&str]) {
    line(&started(program, arguments));
}

/// A value given with `-e` can be anyone's, so only its name stays.
fn started(program: &str, arguments: &[&str]) -> String {
    let mut words = vec![program.to_owned()];
    let mut before = "";
    for argument in arguments {
        let name = argument.split_once('=').map(|(name, _)| name);
        let name = name.filter(|_| matches!(before, "-e" | "--env"));
        words.push(name.map_or((*argument).to_owned(), |name| format!("{name}=***")));
        before = argument;
    }
    format!("$ {}", redact(&words.join(" ")).replace('\n', " "))
}

/// How a command ended, and what it printed. `quiet`: not that, for one whose output can hold values
/// of an environment (`claude mcp`).
pub fn result(ended: &io::Result<Ended>, is_cancelled: bool, quiet: bool) {
    let ended = match ended {
        Ok(ended) => ended,
        Err(error) => return line(&format!("시작하지 못함: {}", code_of(error))),
    };
    line(&match ended.code {
        _ if is_cancelled => "취소로 중단됨".to_owned(),
        _ if ended.timed_out => "시간 초과로 중단됨".to_owned(),
        Some(code) => format!("종료 코드 {}", code as u32),
        None => "종료 코드 null".to_owned(),
    });
    for output in [&ended.output, &ended.errors] {
        let text = output.trim();
        if quiet || text.is_empty() {
            continue;
        }
        let start = text.char_indices().rev().nth(MOST_OF_OUTPUT - 1);
        line(&text[start.map_or(0, |(at, _)| at)..]);
    }
}

/// What Node calls an error with a file or a program.
pub fn code_of(error: &io::Error) -> String {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const ERROR_LOCK_VIOLATION: i32 = 33;
    let code = match (error.kind(), error.raw_os_error()) {
        (io::ErrorKind::NotFound, _) => "ENOENT",
        (io::ErrorKind::PermissionDenied, _) => "EPERM",
        (io::ErrorKind::AlreadyExists, _) => "EEXIST",
        (io::ErrorKind::DirectoryNotEmpty, _) => "ENOTEMPTY",
        (_, Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)) if cfg!(windows) => "EBUSY",
        _ => return error.to_string(),
    };
    code.to_owned()
}

/// Takes out what must never get into a log. It sees text only, and not where that is from.
fn redact(text: &str) -> String {
    let secret = "token|secret|password|passwd|api[_-]?key|authorization|credential|cookie";
    let mut text = text.to_owned();
    for (pattern, with) in [
        (r"\x1b\[[0-9;?]*[A-Za-z]", ""),
        (r"\r\n?", "\n"),
        (r"[\x00-\x08\x0b-\x1f\x7f]", ""),
        (r"(?i)\bBearer\s+\S+", "Bearer ***"),
        (r"\bsk-[A-Za-z0-9_-]{8,}", "***"),
        (r"\bgh[pousr]_[A-Za-z0-9]{8,}", "***"),
        (r"\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*", "***"),
        (
            &format!(r#"(?i)(["']?[\w-]*(?:{secret})[\w-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)"#),
            "${1}***",
        ),
        // A line that reads NAME=value is how an environment looks.
        (r"(?m)^(\s*[A-Za-z_][\w()]*=).*$", "${1}***"),
    ] {
        let pattern = Regex::new(pattern).expect("a test tries them");
        text = pattern.replace_all(&text, with).into_owned();
    }
    text
}

/// The end of today's log, cut where a character starts; nothing when there is none.
pub fn tail() -> String {
    let bytes = end_of(today().0).unwrap_or_default();
    let is_start = |it: &u8| it & 0b1100_0000 != 0b1000_0000;
    let start = bytes.iter().position(is_start).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[start..]).into_owned()
}

fn end_of(file: PathBuf) -> io::Result<Vec<u8>> {
    let mut log = File::open(file)?;
    let length = log.metadata()?.len();
    log.seek(SeekFrom::Start(length.saturating_sub(MOST)))?;
    let mut bytes = Vec::new();
    log.read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_has_no_secret() {
        for (text, left) in [
            ("\x1b[32mdone\x1b[0m\r\nmore\rend\x07", "done\nmore\nend"),
            ("Authorization: Bearer abc.def", "Authorization: *** ***"),
            ("bearer   abc", "Bearer ***"),
            ("a sk-ant-api03-invented b", "a *** b"),
            ("ghp_invented123 gho_short", "*** gho_short"),
            ("eyJinvented1.invented22.x_y-z.", "***."),
            (
                r#"{"apiKey": "in vented", "a": 1}"#,
                r#"{"apiKey": ***, "a": 1}"#,
            ),
            ("--token=invented --port=1", "--token=*** --port=1"),
            ("my_password : 'in vented' x", "my_password : *** x"),
            (
                "PATH=C:\\a;b\n  ProgramFiles(x86)=c",
                "PATH=***\n  ProgramFiles(x86)=***",
            ),
            ("설치 끝, 종료 코드 0", "설치 끝, 종료 코드 0"),
        ] {
            assert_eq!(redact(text), left, "{text}");
        }
    }

    #[test]
    fn the_line_of_a_command_has_the_name_of_a_variable_and_not_its_value() {
        let arguments = [
            "mcp",
            "add",
            "-e",
            "A=in vented",
            "--env",
            "B=c=d",
            "x",
            "e=f",
        ];
        let line = started("claude.exe", &arguments);
        assert_eq!(line, "$ claude.exe mcp add -e A=*** --env B=*** x e=f");
    }
}
