//! The skills, the rules and the settings of the AI programs (SPEC 3.11), as `install-ai-settings.ts`.

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn apply(_: &Context) -> Result<Outcome, Stop> {
    Err(not_yet())
}
