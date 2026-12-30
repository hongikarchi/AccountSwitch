//! The steps that only macOS has (SPEC 3.12), as `install-mac.ts`.

use serde_json::Value;

use super::step::{not_yet, Context, Outcome};
use crate::setup::{check::list, stop::Stop};

pub fn developer_tools(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn unpack_latest(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn app(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn signed_app(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

pub fn shell_path(_: &Context, _: &Value) -> Result<Outcome, Stop> {
    Err(not_yet())
}

/// Puts the folder of the item's program on the PATH of a new terminal.
pub fn ensure_on_path(context: &Context) -> Result<(), Stop> {
    match list(&context.item["install"]["pathFolders"]) {
        [] => Ok(()),
        _ => Err(not_yet()),
    }
}
