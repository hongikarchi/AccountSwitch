//! Claude Code after an update that stopped midway (SPEC 3.10), and its plugins.

use serde_json::Value;

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn restore(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn plugin(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}
