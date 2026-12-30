//! What the app ships for the AI programs, which `build.rs` puts into the program: `setup-content/` as
//! it is (SPEC 3.11). It is read from there, and never copied as a whole.

/// Every file by its path in that folder, such as `claude/skills/ui-review/SKILL.md`.
pub static CONTENT: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/setup_content.rs"));

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use sha2::{Digest, Sha256};

    use super::*;
    use crate::setup::computer;

    /// A check compares with the hashes among the facts, and an install writes this.
    #[test]
    fn it_is_what_the_checks_compare_with() {
        let content: HashMap<_, _> = CONTENT.iter().copied().collect();
        let facts = computer::facts();
        let skills = facts["check"]["ai"]["skills"].as_object().unwrap();
        assert!(!skills.is_empty());
        for (skill, files) in skills {
            for (file, hash) in files.as_object().unwrap() {
                let name = format!("claude/skills/{skill}/{file}");
                let own = Sha256::digest(content[name.as_str()]);
                let own: String = own.iter().map(|byte| format!("{byte:02x}")).collect();
                assert_eq!(own, hash.as_str().unwrap(), "{name}");
            }
        }
    }
}
