//! The connections of the 키 tab: GitHub, Cloudflare and Vercel, each signed in by its own program
//! (SPEC 8.6, 8.7). Still to come (#439); docs/PLAN.md section 5 says what is shared.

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

pub fn answer(_asked: &mut Asked) -> Answered {
    Err(NOT_FOUND)
}
