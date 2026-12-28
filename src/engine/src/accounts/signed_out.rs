//! Whether the update to this engine signed accounts out (SPEC 2.7): how many are signed out before it
//! changes anything, and how many once it has asked for the use of all of them. Numbers only.

use std::fs;

use serde_json::{json, Value};

use super::{profiles::Profiles, usage::Row, Accounts};
use crate::{javascript::now, json, programs::Provider, whole_file::write_whole};

#[derive(Default)]
pub struct SignedOut {
    /// `None` until they are counted.
    before: Option<u64>,
    after: Option<u64>,
}

impl SignedOut {
    fn is_over(&self) -> bool {
        self.after.is_some_and(|after| Some(after) <= self.before)
    }
}

impl Accounts {
    /// At the first start on this data folder they are counted by the files of the CLIs, as an earlier
    /// engine left no number. Later that one is read.
    pub fn count_signed_out(&self) {
        let file = self.folder.join("signed-out.json");
        let kept = fs::read(&file).ok().and_then(|it| json::parse(&it).ok());
        let mut state = self.state();
        if let Some(kept) = kept {
            let [before, after] = ["before", "after"].map(|it| kept[it].as_u64());
            state.signed_out = SignedOut { before, after };
        } else {
            state.signed_out.before = Some(signed_out_by_files(&state.profiles));
            self.keep_signed_out(&state.signed_out);
        }
    }

    /// What the page says: both numbers while there are more than before. `rows` is the use of all.
    pub fn signed_out(&self, rows: &[Row]) -> Option<Value> {
        let mut state = self.state();
        let counted = &mut state.signed_out;
        let before = counted.before.filter(|_| !counted.is_over())?;
        let after = count(rows);
        // A login that could not be renewed just now can still turn out to be refused.
        if after <= before && rows.iter().any(Row::is_undecided) {
            return None;
        }
        if counted.after.replace(after) != Some(after) {
            self.keep_signed_out(counted);
        }
        (after > before).then(|| json!({ "before": before, "after": after }))
    }

    fn keep_signed_out(&self, counted: &SignedOut) {
        let mut kept = json!({ "before": counted.before });
        if let Some(after) = counted.after {
            kept["after"] = after.into();
        }
        let file = self.folder.join("signed-out.json");
        // Not worth an error elsewhere: it is counted again at the next start.
        if let Err(error) = write_whole(&file, &json::compact(&kept)) {
            eprintln!("{}: {error}", file.display());
        }
    }
}

fn signed_out_by_files(profiles: &Profiles) -> u64 {
    let of = |provider| {
        let ids = profiles.ids(provider).into_iter();
        ids.filter_map(move |id| Row::by_files(profiles, provider, &id).ok())
    };
    let rows: Vec<_> = Provider::ALL.into_iter().flat_map(of).collect();
    count(&rows)
}

fn count(rows: &[Row]) -> u64 {
    let now = now();
    rows.iter().filter(|it| it.is_signed_out(now)).count() as u64
}
