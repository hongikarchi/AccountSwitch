//! Rhino's settings (SPEC 3.3), as `install-rhino.ts`.

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn apply(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}
