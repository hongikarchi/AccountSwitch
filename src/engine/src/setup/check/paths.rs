//! Paths as texts, joined as `node:path` does for the system that is checked. Not `std::path`, which
//! knows only the system it was built for: the tests check a Windows on a Mac and the other way round.

/// `win32.join`, or `posix.join`: the parts one after another, made plain.
pub fn join(windows: bool, parts: &[&str]) -> String {
    let parts: Vec<_> = parts.iter().filter(|it| !it.is_empty()).copied().collect();
    if windows {
        plain('\\', &parts.join("\\").replace('/', "\\"))
    } else {
        plain('/', &parts.join("/"))
    }
}

/// Without empty parts, `.` and `..`. A separator at the end stays.
fn plain(separator: char, path: &str) -> String {
    let root = root_length(separator, path);
    let (root, rest) = path.split_at(root);
    let is_absolute = root.ends_with(separator);
    let mut folders: Vec<&str> = Vec::new();
    for folder in rest.split(separator) {
        match folder {
            "" | "." => {}
            ".." if folders.last().is_some_and(|it| *it != "..") => {
                folders.pop();
            }
            ".." if is_absolute => {}
            folder => folders.push(folder),
        }
    }
    if folders.is_empty() && root.is_empty() {
        return ".".to_owned();
    }
    let mut path = root.to_owned() + &folders.join(&separator.to_string());
    if rest.ends_with(separator) && !folders.is_empty() {
        path.push(separator);
    }
    path
}

/// How long the beginning of a path is that `..` never leaves: `C:\`, `\\server\share\`, `/`.
fn root_length(separator: char, path: &str) -> usize {
    let mut length = 0;
    if separator == '\\' {
        if path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic() {
            length = 2;
        } else if let Some(share) = path.strip_prefix("\\\\") {
            let mut names = share.splitn(3, '\\');
            if let (Some(server @ [_, ..]), Some(share @ [_, ..])) = (
                names.next().map(str::as_bytes),
                names.next().map(str::as_bytes),
            ) {
                length = 3 + server.len() + share.len();
            }
        }
    }
    length + usize::from(path[length..].starts_with(separator))
}

/// The folder that a Windows path is in.
pub fn folder_of(path: &str) -> &str {
    path.rsplit_once('\\').map_or("", |(folder, _)| folder)
}

/// The drive or the shared folder that a full path of Windows is on.
pub fn drive(path: &str) -> &str {
    &path[..root_length('\\', path)]
}

pub fn is_absolute(windows: bool, path: &str) -> bool {
    if windows {
        let path = path.replace('/', "\\");
        path[..root_length('\\', &path)].ends_with('\\')
    } else {
        path.starts_with('/')
    }
}

/// One spelling for a path of Windows, which ignores its case and which way the slashes lean.
pub fn normal(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

/// Fills in `%NAME%`. One that nobody knows stays as it is, so no such file is found.
pub fn expand(template: &str, value: impl Fn(&str) -> Option<String>) -> String {
    let mut expanded = String::new();
    let mut rest = template;
    while let Some(at) = rest.find('%') {
        let (before, from) = rest.split_at(at);
        expanded += before;
        let name = from[1..].split_once('%').map(|(name, _)| name);
        let whole = name
            .filter(|it| !it.is_empty())
            .map_or(1, |it| it.len() + 2);
        let (own, after) = from.split_at(whole);
        match name.filter(|_| whole > 1).and_then(&value) {
            Some(value) => expanded += &value,
            None => expanded += own,
        }
        rest = after;
    }
    expanded + rest
}

/// Whether a folder is on a list of Windows, in any letter case and with or without a `\` at its end.
pub fn windows_list_has(list: &str, folder: &str) -> bool {
    let plain = |it: &str| it.trim().trim_end_matches(['\\', '/']).to_lowercase();
    list.split(';').any(|it| plain(it) == plain(folder))
}

/// The same for a list of macOS, where the case counts.
pub fn mac_list_has(list: &str, folder: &str) -> bool {
    let plain = |it: &str| it.trim_end_matches('/').to_owned();
    let mut folders = list.split(':').filter(|it| !it.is_empty());
    folders.any(|it| plain(it) == plain(folder))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_as_node_does() {
        // Each is what `win32.join` and `posix.join` answered.
        for (parts, joined) in [
            (
                &["C:\\Users\\a", ".codex", "config.toml"][..],
                "C:\\Users\\a\\.codex\\config.toml",
            ),
            (&["C:/Users/a/", "b/c"], "C:\\Users\\a\\b\\c"),
            (&["C:\\a\\b", "..", "c"], "C:\\a\\c"),
            (&["C:\\", "..", "c"], "C:\\c"),
            (&["C:a", "..", "..", "c"], "C:..\\c"),
            (
                &["\\\\nas\\share", "a", "..", "..", "b"],
                "\\\\nas\\share\\b",
            ),
            (&["\\\\nas\\share\\", "a\\"], "\\\\nas\\share\\a\\"),
            (&["", "a", ".", "b"], "a\\b"),
            (&["a", ".."], "."),
            (&["C:\\"], "C:\\"),
        ] {
            assert_eq!(join(true, parts), joined);
        }
        for (parts, joined) in [
            (&["/Users/a/", "/b//c", "."][..], "/Users/a/b/c"),
            (&["/a", "..", "..", "b"], "/b"),
            (&["a", "..", "..", "b"], "../b"),
            (&["C:\\data", "x"], "C:\\data/x"),
        ] {
            assert_eq!(join(false, parts), joined);
        }
    }

    #[test]
    fn a_full_path_begins_at_a_root() {
        for (path, is_full) in [
            ("C:\\a", true),
            ("C:/a", true),
            ("C:a", false),
            ("\\\\nas\\share\\a", true),
            ("/a", true),
            ("a", false),
            ("", false),
            ("한글", false),
        ] {
            assert_eq!(is_absolute(true, path), is_full, "{path}");
        }
        assert_eq!(drive("\\\\nas\\share\\a\\b"), "\\\\nas\\share\\");
        assert_eq!(drive("D:\\a"), "D:\\");
    }

    #[test]
    fn a_name_between_two_signs_is_filled_in_when_it_is_known() {
        let expand = |template| expand(template, |name| (name == "A").then(|| "x".to_owned()));
        assert_eq!(expand("%A%\\b\\%A%"), "x\\b\\x");
        assert_eq!(expand("%B%\\%A%"), "%B%\\x");
        assert_eq!(expand("100%%A%"), "100%x");
        assert_eq!(expand("100% and %"), "100% and %");
    }
}
