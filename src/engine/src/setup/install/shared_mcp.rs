// Cleanup for versions before 0.3.28, shipped in v0.3.28 on 2026-12-14; remove after 2027-06-14 (PLAN 4).
//! Removes connections that every session starts (SPEC 3.3, 3.7, ADR-033), as `install-shared-mcp.ts`:
//! only after the user said yes, only entries that are still what AccountSwitch wrote, and those of each
//! file saved before the first one goes. One of Codex CLI that a project leans on stays.

use serde_json::json;

use super::{
    backups, files,
    step::{Call, Context, Outcome},
};
use crate::{
    json,
    programs::Provider,
    setup::{check::pc, stop::Stop},
};

const FAILED: &str = "공통 연결을 다 지우지 못했습니다. 로그를 확인해 보세요.";
const NOT_READ: &str = "Claude Code 설정 파일을 읽지 못해서 그대로 뒀습니다. 다시 시도해 보세요.";

pub fn remove(context: &Context) -> Result<Outcome, Stop> {
    if !context.replace {
        return Err(Stop::needs_user("REPLACE_NOT_CONFIRMED", FAILED));
    }
    let pass = &context.pass;
    let folder = backups::folder_of(pass, "mcp");
    let mut removed = Vec::new();

    if let Some(claude) = pc::program(Provider::Claude) {
        // The lock of an account switch, until the last entry is out.
        let _lock = context.claude_lock()?;
        let config = files::read(&pass.join(&[&pass.home, ".claude.json"]))?;
        let found = config.map_or(Some(Default::default()), |it| pass.shared_in_claude(&it));
        let found = found.ok_or_else(|| Stop::failed("MCP_FAILED", NOT_READ))?;
        if !found.is_empty() {
            let names: Vec<_> = found.keys().cloned().collect();
            let saved = json::pretty(&json!({ "mcpServers": found })) + "\n";
            files::write(&pass.join(&[&folder, "claude.json"]), saved.as_bytes())?;
            let arguments = ["mcp", "remove", "-s", "user"];
            take_out(context, &claude, &arguments, names, &mut removed)?;
        }
    }

    if let Some(codex) = pc::program(Provider::Codex) {
        let file = pass.join(&[&pass.home, ".codex", "config.toml"]);
        let config = files::read(&file)?.unwrap_or_default();
        let config = String::from_utf8_lossy(&config);
        let (found, _) = pass.shared_in_codex(&config, &file);
        if !found.is_empty() {
            let (names, tables): (_, Vec<_>) = found.into_iter().unzip();
            let saved = pass.join(&[&folder, "codex-config.toml"]);
            files::write(&saved, tables.join("\n").as_bytes())?;
            take_out(context, &codex, &["mcp", "remove"], names, &mut removed)?;
        }
    }

    if removed.is_empty() {
        return Ok(Outcome::ran());
    }
    backups::remove_old(pass, "mcp", &folder);
    let programs = pass.names_of_programs(&removed);
    // With `/`: Korean fonts draw `\` as ₩.
    let shown = folder.strip_prefix(&pass.home).unwrap_or(&folder);
    let shown = shown.replace('\\', "/");
    Ok(Outcome {
        note: Some(format!(
            "{programs} 공통 연결을 지웠습니다. 백업은 ~{shown} 에 있습니다."
        )),
        ..Outcome::ran()
    })
}

/// The program's own command takes the entries out, so the rest of its file stays as it is.
fn take_out(
    context: &Context,
    program: &str,
    arguments: &[&str],
    names: Vec<String>,
    removed: &mut Vec<String>,
) -> Result<(), Stop> {
    for name in names {
        let ended = context.exec(&Call {
            program,
            arguments: [arguments, &[&name]].concat(),
            folder: Some(&context.pass.home),
            // Its commands can print settings (SPEC 3.7).
            quiet: true,
            ..Call::default()
        })?;
        if !ended.is_ok_and(|it| it.code == Some(0)) {
            return Err(Stop::failed("MCP_FAILED", FAILED));
        }
        removed.push(name);
    }
    Ok(())
}
