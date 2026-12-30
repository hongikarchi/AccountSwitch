//! `npm run dev:ai-sync` (SPEC 3.11, "Developer command"): the rules and the skills that this build
//! holds go to this computer, by the plan and the writer of a press. It starts no server and no other
//! program, and it reads no login. A release does not have it.

use std::{convert::Infallible, env, error::Error, io, path::Path, time::Instant};

use serde_json::Value;

use super::{
    ai_settings::{
        write_rows,
        Action::{Replace, Same, Skip},
        Choices, Row,
    },
    backups,
    step::Context,
};
use crate::{
    running::Cancel,
    setup::{check::Pass, computer},
};

/// What starts it; its own options follow.
pub const OPTION: &str = "--dev-ai-sync";
const DRY_RUN: &str = "--dry-run";
const REPLACE: &str = "--replace";

/// The settings of the programs stay with the app's button.
fn is_in_scope(row: &Row) -> bool {
    let kind = row.id.split(':').next().unwrap_or_default();
    matches!(kind, "rules" | "skill" | "agents-skill" | "agents-skills")
}

pub fn run(data_folder: &Path) -> Result<(), Box<dyn Error>> {
    let options: Vec<_> = env::args().skip_while(|it| it != OPTION).skip(1).collect();
    let is_unknown = |it: &&String| ![DRY_RUN, REPLACE].contains(&it.as_str());
    let unknown: Vec<_> = options.iter().filter(is_unknown).cloned().collect();
    if !unknown.is_empty() {
        let unknown = unknown.join(" ");
        return Err(format!("Unknown option: {unknown} (known: {DRY_RUN},{REPLACE})").into());
    }
    let is_given = |option| options.iter().any(|it| it == option);
    let (is_dry, replaces) = (is_given(DRY_RUN), is_given(REPLACE));

    computer::start(data_folder);
    let mut facts = computer::facts();
    let cancel = Cancel::default();
    let context = Context {
        item: &Value::Null,
        precheck: &Value::Null,
        replace: false,
        is_update: false,
        pass: Pass::of(Vec::new(), &mut facts, &computer::platform(), &cancel),
        facts: Value::Null,
        cancel: cancel.clone(),
        kill: cancel,
        // No program gets any time.
        until: Instant::now(),
    };
    let pass = &context.pass;
    let mut choices = Choices::saved()?;
    // As if the hooks were the user's own business and Paseo gave no answer: both are out of scope.
    let for_plan = Choices {
        is_notice_off: true,
        has_clone_hint: true,
        ..choices.clone()
    };
    let Ok(rows) = pass.plan_ai_settings(&for_plan, |_, _| {
        Ok::<_, Infallible>(Err(io::ErrorKind::Unsupported.into()))
    });

    let is_left = |row: &Row| !row.is_pending() || row.action == Replace && !replaces;
    let chosen = rows.iter().filter(|row| is_in_scope(row) && !is_left(row));
    let chosen = chosen.filter(|_| !is_dry);
    let before = choices.written.clone();
    let written = write_rows(&context, chosen, &mut choices, |_| {});
    let is_new = |(id, hash): &(String, Value)| before.get(id) != Some(hash);
    let new: Vec<_> = choices.written.into_iter().filter(is_new).collect();
    if !new.is_empty() {
        // Read again: the app may have saved something meanwhile.
        let mut choices = Choices::saved()?;
        choices.written.extend(new);
        choices.save()?;
    }
    if written.failed.is_empty() {
        backups::remove_old(pass, "ai-settings", &written.backup);
    }

    println!("Saved AI settings choices: {}\n", data_folder.display());
    let width = rows.iter().map(|row| row.id.len()).max().unwrap_or(0);
    let is_failed = |row: &Row| written.failed.iter().any(|it| it.id == row.id);
    for row in &rows {
        let note = match row.action {
            _ if !is_in_scope(row) => "out of scope: use the app (AI 작업 설정)",
            Same => "",
            Skip => "left alone",
            Replace if !replaces => {
                "changed on this PC: skipped (run with --replace to back it up and replace it)"
            }
            _ if is_dry => "would apply",
            _ if is_failed(row) => &format!("FAILED: {}", row.failure()),
            _ => "applied",
        };
        let is_paseo = row.id.starts_with("paseo");
        let action = if is_paseo { "-" } else { row.action.name() };
        let line = format!("{:width$}  {action:<7}  {note}", row.id);
        println!("{}", line.trim_end());
    }
    if written.is_backed_up {
        println!("\nBackups: {}", pass.show(&written.backup));
    }
    if is_dry {
        println!("\nDry run: nothing was written.");
    }
    match written.failed.len() {
        0 => Ok(()),
        count => Err(format!("{count} could not be written").into()),
    }
}
