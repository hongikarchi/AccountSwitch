//! The keys and site logins that skills use (SPEC 8, ADR-026, ADR-057). It is neither the switching
//! of accounts nor the setup, and never holds a Claude, Codex, GitHub or AccountSwitch login.

mod entry;
mod seal;
#[cfg(feature = "stand-ins")]
mod stand_ins;
mod store;

use std::{error::Error, path::Path, sync::OnceLock};

use serde_json::Value;

use crate::{
    access::{INVALID_INPUT, NOT_FOUND},
    routes::{texts, Answered, Asked},
};
use entry::Sent;
use seal::Keeper;
use store::Store;

static STORE: OnceLock<Store> = OnceLock::new();

/// Called once, before the first question.
pub fn start(data_folder: &Path) -> Result<(), Box<dyn Error>> {
    STORE.get_or_init(|| Store::new(data_folder.to_owned(), Keeper::of_this_computer()));
    Ok(())
}

/// Called when the engine ends, also when `start` never was. `answer` is still asked meanwhile: what
/// would change the store then waits until the process is gone, and nobody hears that it was done.
pub fn end() {
    if let Some(store) = STORE.get() {
        store.end();
    }
}

/// `--show-keys`: the rows of the tab.
pub fn shown(data_folder: &Path) -> Result<Value, Box<dyn Error>> {
    Ok(Store::new(data_folder.to_owned(), Keeper::of_this_computer()).list())
}

/// Names and states only: a value goes in and never comes out again.
pub fn answer(asked: &mut Asked) -> Answered {
    let store = STORE.get().ok_or(NOT_FOUND)?;
    let list = match (asked.method, asked.path) {
        ("GET", "/api/v1/secrets") => store.list(),
        ("POST", "/api/v1/secrets") => store.save(&Sent::of(&asked.json()?)?)?,
        ("POST", "/api/v1/secrets/remove") => {
            let input = asked.json()?;
            let [name] = texts(&input, ["name"])?;
            if name.chars().count() > 64 {
                return Err(INVALID_INPUT);
            }
            store.remove(name)?
        }
        _ => return Err(NOT_FOUND),
    };
    Ok((200, list))
}
