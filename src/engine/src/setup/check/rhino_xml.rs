//! What Rhino's settings file says, by the tags alone, as `rhino-xml.ts` reads it.

use regex_lite::Regex;

/// The text of an entry that is directly in Options → `group`, empty for one without a text. `None`:
/// there is no such entry, or the file does not look as Rhino writes it.
pub fn entry<'a>(xml: &'a str, group: &str, key: &str) -> Option<&'a str> {
    let options = Regex::new(r#"<child\s+key="Options"[^>]*?(/?)>"#).expect("a test tries it");
    let options = options.captures(xml)?;
    if options.get(1).is_some_and(|it| !it.is_empty()) {
        return None;
    }
    let group = child(inside(&xml[options.get(0)?.end()..])?, group)?;
    let pattern = format!(r#"<entry\s+key="{key}"\s*(?:/>|>([^<]*)</entry>)"#);
    let entries = Regex::new(&pattern).expect("a test tries it");
    // One in a child of the group is not the group's.
    let is_direct = |at: usize| depth(&group[..at]) == 0;
    let found = entries
        .captures_iter(group)
        .find(|it| it.get(0).is_some_and(|whole| is_direct(whole.start())))?;
    Some(found.get(1).map_or("", |value| value.as_str()))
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

/// What is before the `</child>` that belongs to a `<child>` whose tag has just ended.
fn inside(xml: &str) -> Option<&str> {
    let mut depth = 1;
    let end = tags(xml).into_iter().find(|tag| {
        depth += tag.deeper;
        depth == 0
    })?;
    Some(&xml[..end.start])
}

/// What is in the child with this key, not in one that is deeper.
fn child<'a>(xml: &'a str, key: &str) -> Option<&'a str> {
    let key = format!("key=\"{key}\"");
    let mut depth = 0;
    let found = tags(xml).into_iter().find(|tag| {
        let named = tag.attributes.trim_start();
        let is_it = depth == 0 && tag.deeper >= 0 && named.starts_with(&key);
        depth += tag.deeper;
        is_it
    })?;
    (found.deeper > 0).then(|| inside(&xml[found.end..]))?
}

/// Whether an earlier version's command is among those that Rhino runs at its start. One in quotes is
/// an argument of another command. Rhino may save the apostrophes as entities.
pub fn has_retired_command(commands: &str, tray: &str) -> bool {
    let commands = commands.replace("&apos;", "'");
    let quote = |text: &str| ["\"", "&quot;"].into_iter().find(|it| text.starts_with(it));
    let is_space = crate::javascript::is_space;
    let mut rest = commands.as_str();
    let mut is_start = true;
    while let Some(first) = rest.chars().next() {
        if let Some(open) = quote(rest) {
            let quoted = &rest[open.len()..];
            let ends = quoted
                .char_indices()
                .find_map(|(at, _)| Some(at + quote(&quoted[at..])?.len()));
            rest = &quoted[ends.unwrap_or(quoted.len())..];
            is_start = false;
            continue;
        }
        let begins = |command: &&str| {
            let after = rest.strip_prefix(*command);
            after.is_some_and(|after| after.chars().next().is_none_or(is_space))
        };
        if is_start && ["_mcpstart", tray].iter().any(begins) {
            return true;
        }
        is_start = is_space(first);
        rest = &rest[first.len_utf8()..];
    }
    false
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
    fn a_retired_command_counts_outside_quotes_and_as_a_whole() {
        let has = |commands: &str| has_retired_command(commands, "_-Run (P('x'))");
        for commands in [
            "_mcpstart",
            "_Other _mcpstart",
            "a\n_mcpstart b",
            "_-Run (P(&apos;x&apos;))",
            "\"a\" _-Run (P('x'))",
        ] {
            assert!(has(commands), "{commands}");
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
            assert!(!has(commands), "{commands}");
        }
    }
}
