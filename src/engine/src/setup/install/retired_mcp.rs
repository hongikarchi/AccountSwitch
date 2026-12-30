//! Removes connections that AccountSwitch no longer makes (SPEC 3.3).

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn remove(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}
