//! The quick connection to an open Rhino, Blender or ZWCAD (SPEC 3.3), as `window-control.ts`.

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn install(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}
