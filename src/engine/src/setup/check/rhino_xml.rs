//! What Rhino's settings file says, by the tags alone, and the two changes that the setup makes in it, as
//! `rhino-xml.ts`. Only the entry in question changes; every other byte stays (SPEC 3.8).

use std::ops::Range;

use regex_lite::Regex;

use super::Pass;
use crate::javascript::is_space;

const WARNING: &str = "EnableFileLockingOpenWarning";

/// Where an entry is in the file, and its text. That is empty for one without a text.
struct Entry {
    whole: Range<usize>,
    text: Range<usize>,
}

/// The text of an entry that is directly in Options → `group`, empty for one without a text. `None`:
/// there is no such entry, or the file does not look as Rhino writes it.
pub fn entry<'a>(xml: &'a str, group: &str, key: &str) -> Option<&'a str> {
    find(xml, group, key).map(|it| &xml[it.text])
}

fn find(xml: &str, group: &str, key: &str) -> Option<Entry> {
    let options = options(xml)?;
    let group = child(xml, options, group)?;
    let pattern = format!(r#"<entry\s+key="{key}"\s*(?:/>|>([^<]*)</entry>)"#);
    let entries = Regex::new(&pattern).expect("a test tries it");
    let inner = &xml[group.clone()];
    // One in a child of the group is not the group's.
    let is_direct = |at: usize| depth(&inner[..at]) == 0;
    let found = entries
        .captures_iter(inner)
        .find(|it| it.get(0).is_some_and(|whole| is_direct(whole.start())))?;
    let place = |it: regex_lite::Match| group.start + it.start()..group.start + it.end();
    let whole = place(found.get(0)?);
    let text = found.get(1).map_or(whole.end..whole.end, place);
    Some(Entry { whole, text })
}

/// What is in the child for Rhino's own options. `None`: the file does not look as Rhino writes it.
fn options(xml: &str) -> Option<Range<usize>> {
    let options = Regex::new(r#"<child\s+key="Options"[^>]*?(/?)>"#).expect("a test tries it");
    let options = options.captures(xml)?;
    if options.get(1).is_some_and(|it| !it.is_empty()) {
        return None;
    }
    inside(xml, options.get(0)?.end())
}

impl Pass {
    /// The settings with the warning on about a file that another PC has open. The inner `None`: it is
    /// on already, as it is without an entry. The outer one: the file does not look as Rhino writes it.
    pub fn with_rhino_warning(xml: &str) -> Option<Option<String>> {
        options(xml)?;
        let entry = find(xml, "FileSettings", WARNING);
        let off = entry.filter(|it| !xml[it.text.clone()].trim().eq_ignore_ascii_case("true"));
        Some(off.map(|Entry { whole, .. }| {
            let (before, after) = (&xml[..whole.start], &xml[whole.end..]);
            format!("{before}<entry key=\"{WARNING}\">True</entry>{after}")
        }))
    }
}

/// A tag of a `<child>`: where it begins and ends, its attributes, and how much deeper it leads.
struct Tag<'a> {
    start: usize,
    end: usize,
    attributes: &'a str,
    deeper: i32,
}

fn tags(xml: &str) -> Vec<Tag<'_>> {
    let tags = Regex::new(r"<child\b([^>]*?)(/?)>|</child\s*>").expect("a test tries it");
    let tag = |found: regex_lite::Captures<'_>| {
        let whole = found.get(0).expect("the whole of it");
        let group = |at| found.get(at).map(|it: regex_lite::Match| it.range());
        Tag {
            start: whole.start(),
            end: whole.end(),
            attributes: group(1).map_or("", |at| &xml[at]),
            deeper: match group(2) {
                None => -1,
                Some(at) => i32::from(at.is_empty()),
            },
        }
    };
    tags.captures_iter(xml).map(tag).collect()
}

fn depth(xml: &str) -> i32 {
    tags(xml).iter().map(|tag| tag.deeper).sum()
}

/// What a `<child>` whose tag ends at `from` holds, up to its own `</child>`.
fn inside(xml: &str, from: usize) -> Option<Range<usize>> {
    let mut depth = 1;
    let end = tags(&xml[from..]).into_iter().find(|tag| {
        depth += tag.deeper;
        depth == 0
    })?;
    Some(from..from + end.start)
}

/// What is in the child with this key of what is `within`, not in one that is deeper.
fn child(xml: &str, within: Range<usize>, key: &str) -> Option<Range<usize>> {
    let key = format!("key=\"{key}\"");
    let mut depth = 0;
    let found = tags(&xml[within.clone()]).into_iter().find(|tag| {
        let named = tag.attributes.trim_start();
        let is_it = depth == 0 && tag.deeper >= 0 && named.starts_with(&key);
        depth += tag.deeper;
        is_it
    })?;
    (found.deeper > 0).then(|| inside(xml, within.start + found.end))?
}

// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
/// The settings without the two commands that earlier versions had Rhino run at its start. `None`:
/// neither is there.
pub fn without_retired_commands(xml: &str, tray: &str) -> Option<String> {
    let Entry { text, .. } = find(xml, "General", "StartupCommands")?;
    let commands = &xml[text.clone()];
    let left = without_retired(commands, tray);
    (left != commands).then(|| format!("{}{left}{}", &xml[..text.start], &xml[text.end..]))
}

/// Each goes with the space before it. One in quotes is an argument of another command and stays.
fn without_retired(commands: &str, tray: &str) -> String {
    let quote = |text: &str| ["\"", "&quot;"].into_iter().find(|it| text.starts_with(it));
    let after_retired = |text| {
        let mut after = ["_mcpstart", tray]
            .into_iter()
            .filter_map(|it| after(text, it));
        after.find(|it| it.chars().next().is_none_or(is_space))
    };
    let mut left = String::new();
    let mut rest = commands;
    let mut is_start = true;
    while let Some(first) = rest.chars().next() {
        let command = rest.strip_prefix(' ').or(is_start.then_some(rest));
        if let Some(after) = command.and_then(after_retired) {
            rest = after;
            is_start = false;
            continue;
        }
        let length = quote(rest).map_or(first.len_utf8(), |open| {
            let quoted = &rest[open.len()..];
            let mut ends = quoted.char_indices();
            let end = ends.find_map(|(at, _)| Some(at + quote(&quoted[at..])?.len()));
            open.len() + end.unwrap_or(quoted.len())
        });
        let (own, after) = rest.split_at(length);
        left += own;
        rest = after;
        is_start = is_space(first);
    }
    left
}

/// What comes after this command at the beginning of a text. Rhino may save its apostrophes as entities.
fn after<'a>(text: &'a str, command: &str) -> Option<&'a str> {
    let mut parts = command.split('\'');
    let first = text.strip_prefix(parts.next()?)?;
    parts.try_fold(first, |rest, part| {
        let rest = rest.strip_prefix('\'').or(rest.strip_prefix("&apos;"))?;
        rest.strip_prefix(part)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"<settings><settings><child key="Other"><entry key="A">0</entry></child>
        <child key="Options">
          <child key="Empty" />
          <child key="Deeper"><child key="General"><entry key="A">1</entry></child></child>
          <child key="General">
            <child key="Inner"><entry key="A">2</entry></child>
            <entry key="A"> 3 </entry><entry key="B" />
          </child>
        </child></settings></settings>"#;

    #[test]
    fn an_entry_is_found_only_where_it_belongs() {
        assert_eq!(entry(FILE, "General", "A"), Some(" 3 "));
        assert_eq!(entry(FILE, "General", "B"), Some(""));
        assert_eq!(entry(FILE, "General", "C"), None);
        assert_eq!(entry(FILE, "Inner", "A"), None);
        assert_eq!(entry(FILE, "Empty", "A"), None);
        assert_eq!(entry("<child key=\"Options\"/>", "General", "A"), None);
        assert_eq!(
            entry(&FILE.replace("</child></settings>", ""), "General", "A"),
            None
        );
    }

    #[test]
    fn only_a_warning_that_is_off_is_turned_on() {
        let file = |entry: &str| {
            FILE.replace(
                "<child key=\"Empty\" />",
                &format!("<child key=\"FileSettings\">{entry}</child>"),
            )
        };
        let on = "<entry key=\"EnableFileLockingOpenWarning\">True</entry>";
        for off in [
            on.replace("True", " false "),
            on.replace(">True</entry>", " />"),
        ] {
            assert_eq!(Pass::with_rhino_warning(&file(&off)), Some(Some(file(on))));
        }
        for right in [on, &on.replace("True", " true "), ""] {
            assert_eq!(Pass::with_rhino_warning(&file(right)), Some(None));
        }
        for unknown in ["", "<child key=\"Options\"/>", "<child key=\"Options\">"] {
            assert_eq!(Pass::with_rhino_warning(unknown), None);
        }
    }

    #[test]
    fn a_retired_command_goes_only_outside_quotes_and_as_a_whole() {
        let left = |commands: &str| without_retired(commands, "_-Run (P('x'))");
        for (commands, expected) in [
            ("_mcpstart", ""),
            ("_mcpstart _mcpstart", ""),
            ("_Other  _mcpstart", "_Other "),
            ("a\n_mcpstart b", "a\n b"),
            (
                "_A &amp; _mcpstart _B _-Run (P(&apos;x&apos;)) _C",
                "_A &amp; _B _C",
            ),
            ("\"a\" _-Run (P('x'))", "\"a\""),
        ] {
            assert_eq!(left(commands), expected, "{commands}");
        }
        for commands in [
            "",
            "_mcpstarter",
            "x_mcpstart",
            "\"_mcpstart\"",
            "&quot;a _mcpstart b&quot; c",
            "\"a\"_mcpstart",
            "\"a _mcpstart",
        ] {
            assert_eq!(left(commands), commands);
        }
        let file = FILE.replace("\"B\" />", "\"StartupCommands\" >_A _mcpstart</entry>");
        let changed = without_retired_commands(&file, "_-Run");
        assert_eq!(changed, Some(file.replace(" _mcpstart", "")));
        assert_eq!(without_retired_commands(FILE, "_-Run"), None);
    }
}
