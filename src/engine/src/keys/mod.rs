//! The keys and site logins that skills use (SPEC 8, ADR-026). Still to come (#440); docs/PLAN.md
//! section 5 says what is shared.

use std::{error::Error, path::Path};

use crate::{
    access::NOT_FOUND,
    routes::{Answered, Asked},
};

/// Called once, before the first question. An error ends the engine. What takes long goes into a
/// thread.
pub fn start(_data_folder: &Path) -> Result<(), Box<dyn Error>> {
    Ok(())
}

/// Called when the engine ends, also when `start` never was. The engine waits up to 9 seconds for it,
/// and still asks `answer` meanwhile: what must not be cut off is not begun any more.
pub fn end() {}

pub fn answer(asked: &mut Asked) -> Answered {
    if (asked.method, asked.path) == ("POST", "/api/v1/secrets/remove") {
        // A body is refused as by today's engine; for the rest there is nothing here yet.
        asked.json()?;
    }
    Err(NOT_FOUND)
}
