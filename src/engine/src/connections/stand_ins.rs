//! What a test hands to the connections in place of the real programs, as in
//! `tests/helpers/engine/node-engine.mjs`.

use std::time::Duration;

use super::find::Launch;
use crate::stand_ins::given;

/// The script that Node runs in place of this program. One that the test does not name is missing,
/// never the real one; with `installed` there is no answer, and it is looked for as always.
pub fn program(name: &str) -> Option<Option<Launch>> {
    let given = given();
    let script = given["programs"][name].as_str();
    if script == Some("installed") {
        return None;
    }
    Some(script.and_then(|script| {
        Some(Launch {
            program: given["node"].as_str()?.into(),
            script: Some(script.into()),
        })
    }))
}

/// How long a sign-in may take, in place of the service's own limit.
pub fn login_limit() -> Option<Duration> {
    given()["loginLimitMs"].as_u64().map(Duration::from_millis)
}
