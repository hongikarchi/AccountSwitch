//! JSON files that other programs own, such as `~/.claude.json`: read, and written back as they were
//! but for what the engine changes (ADR-055). What comes out is what `JSON.stringify` of today's
//! engine writes; `tests/helpers/engine/json-forms.json` holds the forms, and where the two differ.

use std::borrow::Cow;

use serde_json::Value;

/// JavaScript cuts texts between the two halves of a character, such as an emoji, and writes the half
/// as `\ud83d`. A Rust text cannot hold one, so here it is this sign and the four digits. Unicode
/// keeps the sign out of texts for good; one that is there all the same is `fdd0` after itself.
const HALF: char = '\u{fdd0}';

/// Reads a file as Node does: what is no UTF-8 becomes U+FFFD.
pub fn parse(bytes: &[u8]) -> serde_json::Result<Value> {
    serde_json::from_str(&mark_halves(&String::from_utf8_lossy(bytes)))
}

/// As `JSON.stringify(value)`.
pub fn compact(value: &Value) -> String {
    unmark_halves(&value.to_string())
}

/// As `JSON.stringify(value, null, 2)`, which has no line end at its end.
pub fn pretty(value: &Value) -> String {
    unmark_halves(&format!("{value:#}"))
}

fn mark_halves(text: &str) -> Cow<'_, str> {
    if !text.contains("\\u") && !text.contains(HALF) {
        return text.into();
    }
    let mut marked = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(['\\', HALF]) {
        let (before, from) = rest.split_at(at);
        marked += before;
        let (mark, length) = match escaped(from) {
            Some(0xd800..=0xdbff)
                if matches!(from.get(6..).and_then(escaped), Some(0xdc00..=0xdfff)) =>
            {
                (None, 12)
            }
            Some(half @ (0xd800..=0xdfff | 0xfdd0)) => (Some(half), 6),
            Some(_) => (None, 6),
            None if from.starts_with(HALF) => (Some(0xfdd0), HALF.len_utf8()),
            // A backslash and what it stands before.
            None => (None, from.chars().take(2).map(char::len_utf8).sum()),
        };
        match mark {
            Some(code) => marked += &format!("{HALF}{code:04x}"),
            None => marked += &from[..length],
        }
        rest = &from[length..];
    }
    marked += rest;
    marked.into()
}

/// The number of a `\u1234` that the text begins with.
fn escaped(text: &str) -> Option<u32> {
    let digits = text.strip_prefix("\\u")?.get(..4)?;
    let all = digits.bytes().all(|it| it.is_ascii_hexdigit());
    all.then(|| u32::from_str_radix(digits, 16).ok()).flatten()
}

fn unmark_halves(text: &str) -> String {
    let mut parts = text.split(HALF);
    let mut unmarked = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let half = escaped(&format!("\\u{part}")).filter(|it| (0xd800..=0xdfff).contains(it));
        if half.is_some() {
            unmarked += "\\u";
            unmarked += part;
        } else {
            unmarked.push(HALF);
            unmarked += part.strip_prefix("fdd0").unwrap_or(part);
        }
    }
    unmarked
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// `tests/json-forms.test.mjs` shows that JavaScript does what the file says it does.
    #[test]
    fn every_form_comes_out_as_todays_engine_writes_it() {
        let forms = include_str!("../../../tests/helpers/engine/json-forms.json");
        let forms: Value = serde_json::from_str(forms).unwrap();
        for form in forms.as_array().unwrap() {
            let name = form["form"].as_str().unwrap();
            let text = |field: &str| match &form[field] {
                Value::Array(lines) => {
                    let lines: Vec<_> = lines.iter().map(|it| it.as_str().unwrap()).collect();
                    Some(lines.join("\n"))
                }
                other => other.as_str().map(str::to_owned),
            };
            let bytes = match text("readHex") {
                Some(hex) => (0..hex.len())
                    .step_by(2)
                    .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
                    .collect(),
                None => text("read").unwrap().into_bytes(),
            };
            let read = parse(&bytes);
            let Some(compactly) = text("rust").or_else(|| text("compact")) else {
                assert!(read.is_err(), "{name}");
                continue;
            };
            let value = read.unwrap_or_else(|error| panic!("{name}: {error}"));
            assert_eq!(compact(&value), compactly, "{name}");
            if let Some(lines) = text("pretty") {
                assert_eq!(pretty(&value), lines, "{name}");
            }
        }
    }

    /// `clippy.toml` refuses `remove`, which puts the last key into the gap.
    #[test]
    fn what_is_changed_leaves_the_rest_in_its_place() {
        let mut value = parse(br#"{"a":1.0,"b":2,"c":3,"d":4}"#).unwrap();
        let keys = value.as_object_mut().unwrap();
        keys.shift_remove("b");
        keys["c"] = json!(1_893_456_000_000_u64);
        keys.insert("e".into(), json!(null));
        assert_eq!(
            compact(&value),
            r#"{"a":1.0,"c":1893456000000,"d":4,"e":null}"#
        );
    }

    #[test]
    fn what_is_nested_too_deep_is_refused_and_does_not_end_the_engine() {
        let nested = |depth: usize| "[".repeat(depth) + &"]".repeat(depth);
        assert!(parse(nested(127).as_bytes()).is_ok());
        assert!(parse(nested(128).as_bytes()).is_err());
        assert!(parse(nested(1_000_000).as_bytes()).is_err());
    }

    #[test]
    fn a_sign_that_did_not_come_from_a_file_does_no_harm() {
        for text in ["\u{fdd0}", "\u{fdd0}d8", "\u{fdd0}한글과", "a\u{fdd0}zzzz"] {
            let value = Value::from(text);
            assert_eq!(compact(&value), format!("\"{text}\""));
        }
    }
}
