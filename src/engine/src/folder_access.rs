//! The data folder is for this user, the system and administrators (SPEC 2.5, ADR-043), in the order
//! of `src/server/folder-access.ts`: what one engine set, the other finds done. On Windows `icacls`
//! sets it, by SID: the names are translated.

use std::{
    error::Error,
    fs, io,
    path::{Path, PathBuf},
};

use crate::data_folder::usual_folder;

type Failed = Box<dyn Error + Send + Sync>;

/// What is the app's to set, decided before anything else writes into the folder. A folder that
/// `ACCOUNTSWITCH_DATA` names, or a link in the usual place leads to, can hold other things, whose
/// permissions are not the app's to change: there only the logins and the launch link are.
pub fn own_paths(directory: &Path, launch_file: &Path) -> io::Result<Vec<PathBuf>> {
    let real = real_path(directory)?;
    let usual = usual_folder()?;
    let whole = fs::read_dir(directory)?.next().is_none()
        || (usual.exists() && !is_link(&usual)? && real_path(&usual)? == real);
    let profiles = directory.join("profiles");
    fs::create_dir_all(&profiles)?;
    if whole {
        return Ok(vec![real]);
    }
    private_file().append(true).open(launch_file)?;
    let mut own = Vec::new();
    for path in [profiles, launch_file.to_owned()] {
        if !is_link(&path)? {
            own.push(path);
        }
    }
    Ok(own)
}

/// Options that make a file which only this user reads. On Windows it follows its folder.
pub fn private_file() -> fs::OpenOptions {
    let mut options = fs::File::options();
    options.create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

fn is_link(path: &Path) -> io::Result<bool> {
    Ok(fs::symlink_metadata(path)?.is_symlink())
}

/// Without links, and on Windows without the prefix `\\?\`, which `icacls` does not take.
fn real_path(path: &Path) -> io::Result<PathBuf> {
    let real = fs::canonicalize(path)?;
    let text = real.to_string_lossy();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return Ok(format!(r"\\{share}").into());
    }
    Ok(text
        .strip_prefix(r"\\?\")
        .map_or(real.clone(), PathBuf::from))
}

/// Fails when something could not be set; the folder is usable all the same.
#[cfg(unix)]
pub fn keep_to_user(_directory: &Path, own: &[PathBuf]) -> Result<(), Failed> {
    use std::os::unix::fs::PermissionsExt;

    for path in own {
        let mode = if fs::symlink_metadata(path)?.is_dir() {
            0o700
        } else {
            0o600
        };
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

#[cfg(windows)]
pub use with_icacls::keep_to_user;

#[cfg(windows)]
mod with_icacls {
    use std::{ffi::OsStr, os::windows::fs::MetadataExt, thread, time::Duration};

    use super::*;
    use crate::{
        access::token,
        programs::of_windows,
        running::{of_system, run},
    };

    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";
    /// Long, because a slow computer goes on while the app runs (`main` waits three seconds).
    const LIMIT: Duration = Duration::from_secs(600);
    const MOST_OUTPUT: usize = 1024 * 1024;

    /// A path below the folder that was asked about, and what Windows has for it:
    /// `profiles\x`, `D:P(A;OICI;FA;;;SY)…`.
    type Entry = (String, String);

    /// Fails when something could not be set; the folder is usable all the same.
    pub fn keep_to_user(directory: &Path, own: &[PathBuf]) -> Result<(), Failed> {
        // A network share knows other accounts than this computer.
        if real_path(directory)?
            .as_os_str()
            .as_encoded_bytes()
            .starts_with(br"\\")
        {
            return Ok(());
        }
        // Each start looks at the folder itself and at the logins. The rest is done only when one of
        // them is not as it should be.
        let (who, (logins, tops)) = thread::scope(|scope| {
            let who = scope.spawn(|| system("whoami.exe", ["/user", "/fo", "csv", "/nh"]));
            let looked = look(directory, own);
            (who.join().expect("it does not panic"), looked)
        });
        let user = User::named_by(&who?).ok_or("whoami.exe names no user")?;
        if logins.iter().all(|entry| user.alone_in(entry))
            && tops.iter().all(|top| user.closed(top))
        {
            return Ok(());
        }
        for (path, top) in own.iter().zip(&tops) {
            let done = user.closed(top);
            let folder = fs::symlink_metadata(path)?.is_dir();
            let grant = |sid: &str| format!("*{sid}{}", if folder { ":(OI)(CI)F" } else { ":F" });
            // The user first, so that no step after it can take the user's access away: the folder
            // can be somebody else's.
            if !done {
                icacls(path, ["/grant", &grant(&user.sid), "/Q"])?;
            }
            // What is inside next and the folder last, so a start that was cut off is done again.
            follow(path, folder)?;
            if done {
                continue;
            }
            let [user_too, system_too, administrators_too] =
                [&user.sid, SYSTEM, ADMINISTRATORS].map(grant);
            icacls(
                path,
                [
                    "/inheritance:r",
                    "/grant:r",
                    &user_too,
                    &system_too,
                    &administrators_too,
                    "/Q",
                ],
            )?;
            // What is left are entries of the folder's own. icacls takes the letters for a SID too.
            // One at a time: with one it does not know, such as an account of an earlier Windows, it
            // removes none.
            for (_, line) in permissions(directory, path, &[]) {
                for name in user.others(&line) {
                    let _ = icacls(path, ["/remove", &format!("*{name}"), "/Q"]);
                }
            }
            // Once more, for what was made in the folder just before it was closed.
            follow(path, folder)?;
        }

        let (after, now) = look(directory, own);
        let tops = own.iter().zip(&now).filter(|(_, top)| !user.closed(top));
        let tops = tops.map(|(path, _)| path.file_name().unwrap_or_default().to_string_lossy());
        let inside = after.iter().filter(|entry| !user.alone_in(entry));
        let inside = inside.map(|(path, _)| path.splitn(3, '\\').take(2).collect::<Vec<_>>());
        let mut open: Vec<String> = Vec::new();
        for name in tops
            .map(String::from)
            .chain(inside.map(|names| names.join("\\")))
        {
            if !open.contains(&name) {
                open.push(name);
            }
        }
        match open.is_empty() {
            true => Ok(()),
            false => Err(format!("Not set: {}", open.join(", ")).into()),
        }
    }

    /// The entries of all in `profiles`, and those of each of the app's own paths.
    fn look(directory: &Path, own: &[PathBuf]) -> (Vec<Entry>, Vec<Vec<Entry>>) {
        let profiles = &directory.join("profiles");
        thread::scope(|scope| {
            let logins = scope.spawn(|| match has_link(profiles) {
                true => vec![],
                false => permissions(directory, profiles, &["/T"]),
            });
            let tops: Vec<_> = own
                .iter()
                .map(|path| scope.spawn(|| permissions(directory, path, &[])))
                .collect();
            let of = |entries: thread::ScopedJoinHandle<Vec<Entry>>| {
                entries.join().expect("it does not panic")
            };
            (of(logins), tops.into_iter().map(of).collect())
        })
    }

    /// Gives what is in a folder the folder's permissions. WebView2 lets its own sandbox into parts
    /// of its folder: what it set there stays.
    fn follow(path: &Path, folder: bool) -> io::Result<()> {
        if !folder {
            return Ok(());
        }
        let inside = fs::read_dir(path)?.collect::<io::Result<Vec<_>>>()?;
        thread::scope(|scope| {
            for entry in inside.iter().filter(|entry| entry.file_name() != "webview") {
                scope.spawn(|| inherit(entry.path()));
            }
        });
        Ok(())
    }

    /// Gives a path, and all inside it, the permissions of the folder it is in and nothing else. For
    /// a folder `/T` does that at once, but it goes through a link and changes what is there, so a
    /// folder with a link is taken entry by entry. (For a file `/T` means every file of that name
    /// below.) One that is gone or cannot be changed does not keep the others from it.
    fn inherit(path: PathBuf) {
        // A list and no recursion here and below: folders can be in each other more often than a
        // thread has room for, and running out of it would end the engine.
        let mut paths = vec![path];
        while let Some(path) = paths.pop() {
            let Ok(found) = fs::symlink_metadata(&path) else {
                continue;
            };
            if found.is_symlink() {
                continue;
            }
            let linked = found.is_dir() && has_link(&path);
            let all: &[&str] = match found.is_dir() && !linked {
                true => &["/T"],
                false => &[],
            };
            let _ = icacls(&path, ["/reset", "/C", "/Q"].iter().chain(all));
            if linked {
                let inside = fs::read_dir(&path).into_iter().flatten().flatten();
                paths.extend(inside.map(|entry| entry.path()));
            }
        }
    }

    /// Whether there is a link anywhere inside, or a folder that cannot be looked into.
    fn has_link(folder: &Path) -> bool {
        // Every kind of file that stands for another place, not only the two that are called links.
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        let look = || {
            let mut folders = vec![folder.to_owned()];
            while let Some(folder) = folders.pop() {
                for entry in fs::read_dir(folder)? {
                    let entry = entry?;
                    let found = entry.metadata()?;
                    if found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                        return Ok(true);
                    }
                    if found.is_dir() {
                        folders.push(entry.path());
                    }
                }
            }
            io::Result::Ok(false)
        };
        look().unwrap_or(true)
    }

    /// What Windows has for a path (`/T`: and for all inside).
    fn permissions(directory: &Path, path: &Path, all: &[&str]) -> Vec<Entry> {
        let list = directory.join(token() + ".tmp");
        // With /C it goes on after one it cannot read, and ends with an error.
        let options = [OsStr::new("/save"), list.as_os_str()];
        let more = ["/C", "/Q"].iter().chain(all).map(OsStr::new);
        let _ = icacls(path, options.into_iter().chain(more));
        let text = fs::read(&list).unwrap_or_default();
        let _ = fs::remove_file(&list);
        let (units, _) = text.as_chunks();
        let units: Vec<_> = units.iter().copied().map(u16::from_le_bytes).collect();
        entries(&String::from_utf16_lossy(&units))
    }

    /// The pairs of lines that `icacls /save` writes.
    fn entries(text: &str) -> Vec<Entry> {
        let lines: Vec<_> = text.split("\r\n").collect();
        let pairs = lines.windows(2).filter(|pair| pair[1].starts_with("D:"));
        pairs
            .map(|pair| (pair[0].to_owned(), pair[1].to_owned()))
            .collect()
    }

    fn icacls<A: AsRef<OsStr>>(
        path: &Path,
        options: impl IntoIterator<Item = A>,
    ) -> Result<String, Failed> {
        let mut arguments = vec![path.as_os_str().to_owned()];
        arguments.extend(options.into_iter().map(|it| it.as_ref().to_owned()));
        system("icacls.exe", arguments)
    }

    /// What a program of Windows printed; an error when it did not end well.
    fn system<A: AsRef<OsStr>>(
        program: &str,
        arguments: impl IntoIterator<Item = A>,
    ) -> Result<String, Failed> {
        let mut command = of_system(&of_windows(program));
        let ended = run(command.args(arguments), LIMIT, MOST_OUTPUT)?;
        match ended.code {
            Some(0) => Ok(ended.output),
            // With its arguments: they name the folder and the step.
            Some(code) => Err(format!("{command:?} ended with {code}").into()),
            None => Err(format!("{command:?} did not end by itself").into()),
        }
    }

    /// The names behind `;;;` in a line of permissions: a SID, or two letters for a well-known one.
    fn names(line: &str) -> Vec<&str> {
        // From the right: of four `;` in a row the last three belong to the name.
        let mut parts: Vec<_> = line.rsplit(";;;").collect();
        parts.pop();
        let name = |part: &'_ str| part.split([';', ')']).next().unwrap_or_default().len();
        parts
            .iter()
            .map(|part| &part[..name(part)])
            .filter(|name| !name.is_empty())
            .collect()
    }

    struct User {
        sid: String,
        /// Windows writes the built-in administrator as LA.
        built_in: bool,
    }

    impl User {
        /// From the line of `whoami /user /fo csv /nh`: `"desktop\name","S-1-5-21-…"`.
        fn named_by(who: &str) -> Option<Self> {
            let sid = who.trim_end().strip_suffix('"')?.rsplit('"').next()?;
            let numbers = sid.strip_prefix("S-1-")?;
            let plain =
                !numbers.is_empty() && numbers.bytes().all(|it| it.is_ascii_digit() || it == b'-');
            plain.then(|| Self {
                sid: sid.to_owned(),
                built_in: sid.ends_with("-500"),
            })
        }

        fn is(&self, name: &str) -> bool {
            name == self.sid || (self.built_in && name == "LA")
        }

        /// Who else is let in. The system is SY and administrators are BA.
        fn others<'a>(&self, line: &'a str) -> Vec<&'a str> {
            let mut names = names(line);
            names.retain(|name| !self.is(name) && !["SY", "BA"].contains(name));
            names
        }

        fn alone_in(&self, (_, line): &Entry) -> bool {
            !names(line).is_empty() && self.others(line).is_empty()
        }

        /// Whether only this user, the system and administrators are let in, the user by name, and
        /// nothing comes from the folder it is in ("P").
        fn closed(&self, top: &[Entry]) -> bool {
            top.first().is_some_and(|entry| {
                entry.1.starts_with("D:P")
                    && self.alone_in(entry)
                    && names(&entry.1).iter().any(|name| self.is(name))
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const ME: &str = "S-1-5-21-1-2-3-1001";

        fn me() -> User {
            User::named_by(&format!("\"desktop\\name\",\"{ME}\"\r\n")).unwrap()
        }
        fn entry(line: &str) -> Entry {
            ("AccountSwitch".to_owned(), line.replace("ME", ME))
        }

        #[test]
        fn whoami_names_the_user_by_a_number() {
            assert_eq!(me().sid, ME);
            for other in ["", "\"a\",\"b\"", "\"a\",\"S-1-\"", "\"a\",\"S-1-5-x\"", ME] {
                assert!(User::named_by(other).is_none(), "{other}");
            }
        }

        #[test]
        fn a_line_of_permissions_names_everybody_it_lets_in() {
            let line = "D:PAI(A;;;;;WD)(A;OICI;FA;;;SY)(XA;;FX;;;BU;(@User.a==1))(D;;FA;;;S-1-1-0)";
            let mut all = names(line);
            all.sort_unstable();
            assert_eq!(all, ["BU", "S-1-1-0", "SY", "WD"]);
            assert!(names("D:").is_empty());
        }

        #[test]
        fn a_folder_is_done_when_it_names_the_user_and_takes_nothing_from_above() {
            let three = "(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;ME)";
            assert!(me().closed(&[entry(&format!("D:PAI{three}"))]));
            assert!(!me().closed(&[]));
            for open in [
                format!("D:AI{three}"),
                format!("D:PAI{three}(A;;FR;;;BU)"),
                "D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)".to_owned(),
                "D:P".to_owned(),
            ] {
                assert!(!me().closed(&[entry(&open)]), "{open}");
            }
        }

        #[test]
        fn only_the_built_in_administrator_is_written_with_letters() {
            let built_in = User::named_by("\"a\",\"S-1-5-21-1-2-3-500\"").unwrap();
            let line = "D:P(A;OICI;FA;;;LA)(A;OICI;FA;;;SY)";
            assert!(built_in.closed(&[entry(line)]));
            assert_eq!(me().others(line), ["LA"]);
        }

        #[test]
        fn folders_in_each_other_may_be_many() {
            let root = std::env::temp_dir().join(format!("accountswitch-deep-{}", token()));
            let mut deepest = root.clone();
            deepest.extend(["a"; 1500]);
            fs::create_dir_all(&deepest).unwrap();
            let found = has_link(&root);
            fs::remove_dir_all(&root).unwrap();
            assert!(!found);
            assert!(has_link(&root), "what cannot be looked into counts as one");
        }

        #[test]
        fn what_icacls_writes_is_a_name_and_a_line_for_each() {
            let text = "profiles\r\nD:AI(A;;;;;SY)\r\nprofiles\\a b\r\nD:P\r\n";
            let given = entries(text);
            let given: Vec<_> = given
                .iter()
                .map(|(a, b)| (a.as_str(), b.as_str()))
                .collect();
            assert_eq!(
                given,
                [("profiles", "D:AI(A;;;;;SY)"), ("profiles\\a b", "D:P")]
            );
            assert!(entries("").is_empty());
        }
    }
}
