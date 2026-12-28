//! Writing a file that must never be half there, such as a login (ADR-055).

use std::{ffi::OsString, fs, io, io::Write, path::Path, thread, time::Duration};

use crate::{access::token, folder_access::private_file};

/// Windows refuses to replace a file that another program has open, often for a moment only: a virus
/// scanner, or `icacls` at the app's start (ADR-043). Tried again for about a second.
const TRIES_AGAIN: usize = 20;
const TRY_AGAIN: Duration = Duration::from_millis(50);

/// Replaces a file, or makes it, in one step and as `private_file` makes one. After an error it is as
/// it was. Its folder must be there. A link is refused: a plain file would take its place, and what it
/// points to would stay old.
pub fn write_whole(file: &Path, content: &str) -> io::Result<()> {
    if fs::symlink_metadata(file).is_ok_and(|it| it.is_symlink()) {
        return Err(io::Error::other("a link, not a file"));
    }
    // Beside it, because only within one drive does it take one step. No program looks for the name.
    let mut temporary = OsString::from(file);
    temporary.push(format!(".{}.tmp", &token()[..12]));
    let written = private_file()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut new| {
            new.write_all(content.as_bytes())?;
            // Without this a power cut can leave the new name on a file with nothing in it.
            new.sync_all()
        })
        .and_then(|()| replace(temporary.as_ref(), file));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

fn replace(temporary: &Path, file: &Path) -> io::Result<()> {
    for _ in 0..TRIES_AGAIN {
        match rename(temporary, file) {
            Err(error) if is_in_use(&error) => thread::sleep(TRY_AGAIN),
            done => return done,
        }
    }
    rename(temporary, file)
}

fn rename(temporary: &Path, file: &Path) -> io::Result<()> {
    #[cfg(feature = "stand-ins")]
    if crate::stand_ins::held(file) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    fs::rename(temporary, file)
}

/// What Node calls EPERM, EACCES and EBUSY.
fn is_in_use(error: &io::Error) -> bool {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const ERROR_LOCK_VIOLATION: i32 = 33;
    let busy = [ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION].map(Some);
    cfg!(windows)
        && (error.kind() == io::ErrorKind::PermissionDenied || busy.contains(&error.raw_os_error()))
}

/// Whether there is no such file, as Node means it. Rust says the same of a network folder that is
/// away for a moment: taken for an empty file, it would be written over when it is back.
pub fn is_missing(error: &io::Error) -> bool {
    const ERROR_BAD_NETPATH: i32 = 53;
    const ERROR_BAD_NET_NAME: i32 = 67;
    let away = [ERROR_BAD_NETPATH, ERROR_BAD_NET_NAME].map(Some);
    let away = cfg!(windows) && away.contains(&error.raw_os_error());
    error.kind() == io::ErrorKind::NotFound && !away
}

/// Whether there is such a file or folder. An error where that cannot be told, for whoever writes a
/// new one when there is none.
pub fn is_there(path: &Path) -> io::Result<bool> {
    match fs::metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if is_missing(&error) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotADirectory => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use std::{env, path::PathBuf, process::id};

    use super::*;

    /// A folder with the file `login.json`, which holds `old`.
    fn folder(name: &str) -> (PathBuf, PathBuf) {
        let folder = env::temp_dir().join(format!("accountswitch-whole-{name}-{}", id()));
        fs::create_dir(&folder).unwrap();
        let file = folder.join("login.json");
        fs::write(&file, "old").unwrap();
        (folder, file)
    }

    fn names(folder: &Path) -> Vec<OsString> {
        let entries = fs::read_dir(folder).unwrap();
        entries.map(|entry| entry.unwrap().file_name()).collect()
    }

    #[test]
    fn a_file_is_made_or_replaced_and_nothing_else_is_left() {
        let (folder, file) = folder("made");
        write_whole(&file, "new").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        fs::remove_file(&file).unwrap();
        write_whole(&file, "한글").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "한글");
        assert_eq!(names(&folder), ["login.json"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn what_cannot_be_replaced_stays_as_it_was() {
        let (folder, file) = folder("stays");
        let place = folder.join("folder");
        fs::create_dir(&place).unwrap();
        fs::write(place.join("inside"), "old").unwrap();
        assert!(write_whole(&place, "new").is_err());
        assert_eq!(fs::read_to_string(place.join("inside")).unwrap(), "old");
        assert!(write_whole(&folder.join("missing").join("login.json"), "new").is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        assert_eq!(names(&folder).len(), 2);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_network_folder_that_is_away_is_not_missing() {
        for (code, missing) in [(2, true), (3, true), (15, true), (53, false), (67, false)] {
            let error = io::Error::from_raw_os_error(code);
            assert_eq!(is_missing(&error), missing, "{error}");
        }
    }

    #[test]
    fn a_file_is_there_or_not() {
        let (folder, file) = folder("there");
        assert!(is_there(&folder).unwrap() && is_there(&file).unwrap());
        assert!(!is_there(&folder.join("other")).unwrap());
        assert!(!is_there(&file.join("other")).unwrap());
        fs::remove_dir_all(&folder).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_stays_and_so_does_what_it_points_to() {
        let (folder, file) = folder("link");
        let link = folder.join("link.json");
        for target in [&file, &folder.join("not there")] {
            std::os::unix::fs::symlink(target, &link).unwrap();
            assert!(write_whole(&link, "new").is_err());
            assert_eq!(&fs::read_link(&link).unwrap(), target);
            fs::remove_file(&link).unwrap();
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        assert_eq!(names(&folder), ["login.json"]);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_another_program_holds_is_waited_for_a_second() {
        use std::{os::windows::fs::OpenOptionsExt, time::Instant};

        const FILE_SHARE_READ: u32 = 1;
        let (folder, file) = folder("held");
        let hold = || {
            let mut options = fs::File::options();
            options.read(true).share_mode(FILE_SHARE_READ);
            options.open(&file).unwrap()
        };
        let held = hold();
        let started = Instant::now();
        assert!(write_whole(&file, "new").is_err());
        assert!(started.elapsed() >= Duration::from_secs(1));
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        assert_eq!(names(&folder), ["login.json"]);
        drop(held);

        let held = hold();
        let release = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        write_whole(&file, "new").unwrap();
        release.join().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        fs::remove_dir_all(&folder).unwrap();
    }
}
