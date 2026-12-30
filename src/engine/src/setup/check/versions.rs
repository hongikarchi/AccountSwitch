//! The one way that versions are compared, as `versions.ts`.

use std::cmp::Ordering;

/// Signs in the order that they come, before digits and letters.
const SIGNS: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

/// As `localeCompare(…, 'en', { numeric: true })`. Any text has a place, such as a version from the
/// registry: numbers count by their value, and the case of a letter only where all else is the same.
pub fn compare(a: &str, b: &str) -> Ordering {
    let is_upper = |text: &str| -> Vec<bool> {
        let letters = text.chars().filter(|it| it.is_alphabetic());
        letters.map(char::is_uppercase).collect()
    };
    let same = || is_upper(a).cmp(&is_upper(b));
    places(a).cmp(&places(b)).then_with(same)
}

/// Each sign, number and letter of a text as something to compare: its kind, then its place in it.
fn places(text: &str) -> Vec<(u8, usize, String)> {
    let mut places = Vec::new();
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let digits = rest.len()
            - rest
                .trim_start_matches(|it: char| it.is_ascii_digit())
                .len();
        let (own, after) = rest.split_at(digits.max(first.len_utf8()));
        rest = after;
        places.push(if digits > 0 {
            let number = own.trim_start_matches('0');
            (2, number.len(), number.to_owned())
        } else if first.is_whitespace() {
            (0, 0, String::new())
        } else if let Some(place) = SIGNS.find(first) {
            (1, place, String::new())
        } else {
            (3, 0, own.to_lowercase())
        });
    }
    places
}

/// The newest of them; of two that are the same the first.
pub fn newest<T>(all: impl Iterator<Item = T>, version: impl Fn(&T) -> &str) -> Option<T> {
    all.reduce(|best, it| {
        let is_newer = compare(version(&it), version(&best)).is_gt();
        if is_newer {
            it
        } else {
            best
        }
    })
}

pub fn is_older(version: &str, than: &str) -> bool {
    compare(version, than).is_lt()
}

/// Whether both are plain versions and the first is the newer one.
pub fn is_newer(version: &str, than: &str) -> bool {
    let (version, than) = (plain(version), plain(than));
    version
        .zip(than)
        .is_some_and(|(version, than)| is_older(&than, &version))
}

/// `2.56.1.windows.2` (what git says) and `2.56.1.2` (what its installer is named) are the same, and
/// `.windows.1` is the plain version. `None`: not a plain version, such as a preview.
pub fn plain(text: &str) -> Option<String> {
    let pattern = r"^v?(\d+\.\d+\.\d+(?:\.\d+)?)(?:\.windows\.(\d+))?$";
    let pattern = regex_lite::Regex::new(pattern).expect("a test tries it");
    let found = pattern.captures(text.trim())?;
    let build = found.get(2).filter(|it| it.as_str() != "1");
    let build = build.map(|it| format!(".{}", it.as_str()));
    Some(found[1].to_owned() + &build.unwrap_or_default())
}

/// Whether a found version satisfies a pin: none, `latest`, `24.x`, `>=22`, or an exact version.
pub fn matches(pinned: Option<&str>, found: &str) -> bool {
    match pinned {
        None | Some("latest") => true,
        Some(pinned) => match (pinned.strip_suffix('x'), pinned.strip_prefix(">=")) {
            (Some(start), _) if start.ends_with('.') => found.starts_with(start),
            (_, Some(least)) => !is_older(found, least),
            _ => found == pinned,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_in_the_order_of_their_numbers() {
        // From old to new, as `newestFirst` puts them the other way round.
        let order = [
            "", "3.0", "3.0.0", "3.0.1", "3.9", "3.10", "3.10 LTS", "5", "a", "A",
        ];
        for (at, a) in order.iter().enumerate() {
            for (other, b) in order.iter().enumerate() {
                assert_eq!(compare(a, b), at.cmp(&other), "{a} {b}");
            }
        }
        assert_eq!(compare("1.02", "1.2"), Ordering::Equal);
    }

    #[test]
    fn only_a_plain_version_is_one() {
        for (text, version) in [
            ("2.56.1.windows.2", Some("2.56.1.2")),
            ("2.56.1.windows.1", Some("2.56.1")),
            (" v24.24.0\n", Some("24.24.0")),
            ("", None),
            ("2.56", None),
            ("1.2.3-beta.1", None),
            ("1.2.3.4.5", None),
            ("x1.2.3", None),
        ] {
            assert_eq!(plain(text).as_deref(), version, "{text}");
        }
    }

    #[test]
    fn a_pin_is_met() {
        for (pinned, found, met) in [
            (None, "1", true),
            (Some("latest"), "1", true),
            (Some("24.x"), "24.15.0", true),
            (Some("24.x"), "2.4.1", false),
            (Some(">=22"), "22.0.0", true),
            (Some(">=22"), "100.1", true),
            (Some(">=22"), "21.9.9", false),
            (Some("1.0.1"), "1.0.1", true),
            (Some("1.0.1"), "1.0.10", false),
        ] {
            assert_eq!(matches(pinned, found), met, "{pinned:?} {found}");
        }
    }
}
