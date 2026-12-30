//! Python, its packages and uv, which has them (SPEC 3.3).

use serde_json::Value;

use super::step::{not_yet, Context, Outcome};
use crate::setup::stop::Stop;

pub fn pip(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn uv_python(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn uv_pip(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn uv_self_update(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}
