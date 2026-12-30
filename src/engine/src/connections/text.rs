//! Reading what the programs print, as the patterns of the Node engine do.

/// Whether one of these is in the text, in any letter case. `words` are written in small letters.
pub fn contains(text: &str, words: &[&str]) -> bool {
    let text = text.to_ascii_lowercase();
    words.iter().any(|word| text.contains(word))
}

/// What JavaScript takes for white space.
pub fn is_space(it: char) -> bool {
    it == '\u{feff}' || (it.is_whitespace() && it != '\u{85}')
}

/// As `trim()` of JavaScript.
pub fn trimmed(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// How long JavaScript says that a text is.
pub fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whether this is the name of an account of GitHub.
pub fn is_github_login(text: &str) -> bool {
    let plain = |it: u8| it.is_ascii_alphanumeric() || it == b'-';
    (1..=39).contains(&text.len()) && text.bytes().all(plain)
}
