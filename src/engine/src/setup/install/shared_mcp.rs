//! Removes connections that every session starts (SPEC 3.3), as `install-shared-mcp.ts`.

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn remove(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}
