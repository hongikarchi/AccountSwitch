//! The log of the setup (SPEC 3.4), as `install-log.ts`, which writes the most of it.

use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
};

use super::computer::data_folder;
use crate::native::local_time;

/// The most that the page gets of it, in bytes.
const MOST: u64 = 64 * 1024;

/// Today's file, and what time it is.
fn today() -> (PathBuf, String) {
    let now = local_time();
    let (day, time) = now.split_once(' ').unwrap_or_default();
    let name = format!("setup-{day}.log");
    (data_folder().join("logs").join(name), time.to_owned())
}

/// Adds a line, in which nothing may be that a log must not have: nobody looks. One that cannot be
/// written stops nothing.
pub fn line(text: &str) {
    let (file, time) = today();
    let _ = fs::create_dir_all(data_folder().join("logs"));
    let log = File::options().create(true).append(true).open(file);
    // At once, since the Node engine may be writing as well.
    let _ = log.and_then(|mut it| it.write_all(format!("[{time}] {text}\n").as_bytes()));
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
