//! Everything an install does to the files of this computer: `InstallFiles` of `install-deps.ts`. A test
//! puts files of its own in the place of the real ones, and every function asks for them first.

use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
    process, thread,
    time::Duration,
};

use sha2::{Digest, Sha256};

#[cfg(feature = "stand-ins")]
use crate::setup::stand_ins::{self, file};
use crate::{
    setup::{
        downloads::{failed, Take},
        stop::Stop,
    },
    whole_file::is_missing,
};

/// The file as it was before AccountSwitch first changed it.
const BACKUP: &str = ".accountswitch-bak";
const MOST_OF_INSTALLER: u64 = 4 * 1024 * 1024 * 1024;
/// An installer that was just ended can hold its file a moment longer.
const TRIES_AGAIN: u32 = 3;
const TRY_AGAIN: Duration = Duration::from_millis(100);

/// `None` only when there is no such file. One that cannot be read at this moment is an error: it is no
/// empty file, and to write in that belief would lose it.
pub fn read(path: &str) -> io::Result<Option<Vec<u8>>> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("read", &[path]) {
        return done.map(|bytes| stand_ins::bytes(&bytes));
    }
    match fs::read(path) {
        Err(error) if is_missing(&error) => Ok(None),
        read => read.map(Some),
    }
}

/// Replaces the file in one step, with the folders above it. A link stays one, and the file keeps its
/// mode.
pub fn write(path: &str, content: &[u8]) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("write", &[path, &stand_ins::text_of(content)]) {
        return done.map(drop);
    }
    let target = fs::canonicalize(path).unwrap_or(path.into());
    fs::create_dir_all(target.parent().unwrap_or(Path::new("")))?;
    let mut temporary = target.clone().into_os_string();
    temporary.push(format!(".{}.tmp", process::id()));
    create_like(&target, temporary.as_ref())?.write_all(content)?;
    fs::rename(temporary, target)
}

/// A new file with the mode of the one that is there.
#[cfg(unix)]
fn create_like(target: &Path, new: &Path) -> io::Result<File> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let Ok(found) = fs::metadata(target) else {
        return File::create(new);
    };
    let mode = found.permissions().mode() & 0o7777;
    let mut options = File::options();
    let file = options.write(true).create(true).truncate(true).mode(mode);
    let file = file.open(new)?;
    // The umask can have taken some of the mode away.
    file.set_permissions(fs::Permissions::from_mode(mode))?;
    Ok(file)
}

/// Windows has no mode.
#[cfg(not(unix))]
fn create_like(_: &Path, new: &Path) -> io::Result<File> {
    File::create(new)
}

pub fn copy(from: &str, to: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("copy", &[from, to]) {
        return done.map(drop);
    }
    fs::copy(from, to).map(drop)
}

/// A folder with all that is in it. A file that is there already is an error and stays.
pub fn copy_tree(from: &str, to: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("copyTree", &[from, to]) {
        return done.map(drop);
    }
    copy_folder(from.as_ref(), to.as_ref())
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (from, to) = (entry.path(), to.join(entry.file_name()));
        if from.is_dir() {
            copy_folder(&from, &to)?;
        } else {
            io::copy(&mut File::open(from)?, &mut File::create_new(to)?)?;
        }
    }
    Ok(())
}

/// The folder and those above it; one that is there is fine.
pub fn make_folder(path: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("makeFolder", &[path]) {
        return done.map(drop);
    }
    fs::create_dir_all(path)
}

pub fn rename(from: &str, to: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("rename", &[from, to]) {
        return done.map(drop);
    }
    fs::rename(from, to)
}

/// A file, or a folder with all that is in it; one that is missing is fine. Only ever for what this code
/// wrote, an old backup of ours (SPEC 3.11), or what a stopped update of Claude Code left (SPEC 3.10).
/// `Context::clean_up` is for where an error must not count.
pub fn remove(path: &str) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("remove", &[path]) {
        return done.map(drop);
    }
    remove_real(path.as_ref())
}

fn remove_real(path: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        // What a link leads to stays.
        let removed = fs::symlink_metadata(path).and_then(|it| match it.is_dir() {
            true => fs::remove_dir_all(path),
            false => fs::remove_file(path),
        });
        match removed {
            Err(error) if is_missing(&error) => return Ok(()),
            Err(_) if tries < TRIES_AGAIN => {
                tries += 1;
                thread::sleep(tries * TRY_AGAIN);
            }
            removed => return removed,
        }
    }
}

/// Only when nothing is in it: an empty folder that stays harms nobody.
pub fn remove_empty_folder(path: &str) {
    #[cfg(feature = "stand-ins")]
    if file("removeEmptyFolder", &[path]).is_some() {
        return;
    }
    let _ = fs::remove_dir(path);
}

/// Why a file must be left as it is.
#[derive(Debug, PartialEq)]
pub enum Untouchable {
    /// It is there and could not be read, which says nothing about what is in it.
    Unreadable,
    /// It would not come out the same after a change, as one in UTF-16 or CP949.
    NotText,
}

/// A file that is not all ours, to change a part of it; `None` when it is not there.
pub fn read_for_edit(path: &str) -> Result<Option<String>, Untouchable> {
    let Some(bytes) = read(path).map_err(|_| Untouchable::Unreadable)? else {
        return Ok(None);
    };
    // UTF-16 without its mark can look like text.
    if bytes.contains(&0) {
        return Err(Untouchable::NotText);
    }
    let text = String::from_utf8(bytes).map_err(|_| Untouchable::NotText)?;
    Ok(Some(text))
}

/// Writes such a file back. Only for a change: the first one keeps what was there before.
pub fn write_with_backup(path: &str, text: &str) -> io::Result<()> {
    let backup = format!("{path}{BACKUP}");
    if read(&backup)?.is_none() {
        copy(path, &backup)?;
    }
    write(path, text.as_bytes())
}

/// The SHA-256 of the file as it is on the disk now, in small letters.
pub fn hash(path: &str) -> io::Result<String> {
    #[cfg(feature = "stand-ins")]
    if let Some(done) = file("hash", &[path]) {
        return done.map(|hash| hash.as_str().unwrap_or_default().to_owned());
    }
    let mut hash = Sha256::new();
    let mut file = File::open(path)?;
    let mut part = vec![0; 64 * 1024];
    loop {
        match file.read(&mut part)? {
            0 => break,
            length => hash.update(&part[..length]),
        }
    }
    let hash = hash.finalize();
    Ok(hash.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Puts what `feed` hands over part by part into the file, in one step at the end. When something goes
/// wrong a file that was there stays, and nothing of the new one is left.
pub fn save(path: &str, feed: impl FnOnce(Take) -> Result<(), Stop>) -> Result<(), Stop> {
    #[cfg(feature = "stand-ins")]
    if stand_ins::installs_here() {
        let mut bytes = Vec::new();
        feed(&mut |part| {
            bytes.extend_from_slice(part);
            Ok(())
        })?;
        let saved = file("save", &[path, &stand_ins::text_of(&bytes)]);
        return saved.expect("asked before").map(drop).map_err(or_next_step);
    }
    save_within(MOST_OF_INSTALLER, path, feed)
}

fn save_within(
    most: u64,
    path: &str,
    feed: impl FnOnce(Take) -> Result<(), Stop>,
) -> Result<(), Stop> {
    let new = format!("{path}.part");
    let folder = Path::new(path).parent().unwrap_or(Path::new(""));
    fs::create_dir_all(folder).map_err(or_next_step)?;
    let mut file = File::create(&new).map_err(or_next_step)?;
    let mut length = 0;
    let fed = feed(&mut |part| {
        length += part.len() as u64;
        if length > most {
            return Err(failed().or_next_step());
        }
        file.write_all(part).map_err(or_next_step)
    });
    drop(file);
    let saved = fed.and_then(|()| fs::rename(&new, path).map_err(or_next_step));
    if saved.is_err() {
        // Why it ended is what counts; the next download replaces what stays.
        let _ = remove_real(new.as_ref());
    }
    saved
}

fn or_next_step(_: io::Error) -> Stop {
    failed().or_next_step()
}

#[cfg(test)]
mod tests {
    use std::env;

    use super::*;

    fn folder(name: &str) -> String {
        let folder = env::temp_dir().join(format!("accountswitch-files-{name}-{}", process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder.to_str().unwrap().to_owned()
    }

    #[test]
    fn a_download_is_there_as_a_whole_or_not_at_all() {
        let folder = folder("save");
        let file = format!("{folder}/downloads/a.exe");
        let feed = |parts: &'static [&[u8]], end: Result<(), Stop>| {
            move |take: Take| parts.iter().try_for_each(|part| take(part)).and(end)
        };
        save_within(6, &file, feed(&[b"abc", b"def"], Ok(()))).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"abcdef");
        // One byte too many, and one that was cancelled.
        let long = save_within(6, &file, feed(&[b"abcdef", b"g"], Ok(())));
        let long = long.unwrap_err();
        assert_eq!((long.reason, long.fallback), ("DOWNLOAD_FAILED", true));
        let cancelled = save_within(6, &file, feed(&[b"g"], Err(Stop::cancelled())));
        assert_eq!(cancelled.unwrap_err().reason, "CANCELLED");
        assert_eq!(fs::read(&file).unwrap(), b"abcdef");
        let names = fs::read_dir(format!("{folder}/downloads")).unwrap();
        assert_eq!(names.count(), 1);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_text_is_changed_and_what_was_there_first_is_kept() {
        let folder = folder("edit");
        let file = format!("{folder}/a.json");
        assert_eq!(read_for_edit(&file), Ok(None));
        assert_eq!(read_for_edit(&folder), Err(Untouchable::Unreadable));
        for not_text in [&b"a\0b\0"[..], b"\xff\xfea", b"\xb0\xa1"] {
            fs::write(&file, not_text).unwrap();
            assert_eq!(read_for_edit(&file), Err(Untouchable::NotText));
        }
        fs::write(&file, "\u{feff}하나").unwrap();
        assert_eq!(read_for_edit(&file), Ok(Some("\u{feff}하나".to_owned())));
        write_with_backup(&file, "둘").unwrap();
        write_with_backup(&file, "셋").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "셋");
        let kept = fs::read_to_string(format!("{file}{BACKUP}"));
        assert_eq!(kept.unwrap(), "\u{feff}하나");
        fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_is_written_again_keeps_its_mode() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let folder = folder("mode");
        let mode_of = |file: &str| fs::metadata(file).unwrap().permissions().mode() & 0o7777;
        let (file, link) = (format!("{folder}/a.json"), format!("{folder}/link.json"));
        write(&file, b"{}").unwrap();
        let usual = format!("{folder}/usual");
        fs::write(&usual, "").unwrap();
        assert_eq!(mode_of(&file), mode_of(&usual), "a new file");
        symlink("a.json", &link).unwrap();
        // The last is more than a umask leaves of it.
        for mode in [0o600, 0o640, 0o666] {
            for path in [&file, &link] {
                fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
                write_with_backup(path, "[]").unwrap();
                assert_eq!(mode_of(&file), mode, "{path}");
            }
        }
        assert_eq!(mode_of(&format!("{file}{BACKUP}")), 0o600);
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_missing_file_is_no_file_and_any_other_error_is_one() {
        let folder = folder("read");
        let file = format!("{folder}/new/a.txt");
        assert_eq!(read(&file).unwrap(), None);
        write(&file, b"one").unwrap();
        write(&file, b"two").unwrap();
        assert_eq!(read(&file).unwrap().unwrap(), b"two");
        assert_eq!(fs::read_dir(format!("{folder}/new")).unwrap().count(), 1);
        assert!(read(&folder).is_err(), "a folder is no empty file");
        // Not even an empty folder goes while something is in it.
        remove_empty_folder(&format!("{folder}/new"));
        let hash = "3fc4ccfe745870e2c0d99f71f30ff0656c8dedd41cc1d7d3d376b0dbe685e2f3";
        assert_eq!(super::hash(&file).unwrap(), hash);

        copy_tree(&format!("{folder}/new"), &format!("{folder}/copy/deep")).unwrap();
        let copied = format!("{folder}/copy/deep/a.txt");
        assert_eq!(read(&copied).unwrap().unwrap(), b"two");
        let again = copy_tree(&format!("{folder}/new"), &format!("{folder}/copy/deep"));
        assert_eq!(again.unwrap_err().kind(), io::ErrorKind::AlreadyExists);

        remove(&copied).unwrap();
        remove(&copied).unwrap();
        remove(&folder).unwrap();
        assert!(!Path::new(&folder).exists());
    }
}
