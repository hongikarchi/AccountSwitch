//! What a test hands to the keys (ADR-052).

/// Whether a script stands in for `security` of macOS: then the key is in that keychain, whatever
/// this computer is.
pub fn keychain() -> bool {
    crate::stand_ins::given()["programs"]["security"].is_string()
}
