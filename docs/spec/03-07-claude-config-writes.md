### 3.7 Writes to the Claude config

The plugin commands of 3.3 run under the same Claude lock, with the default user configuration. Never log their output.

`claude mcp remove` (`shared-mcp`, 3.3) runs inside the lock of an account switch (`src/engine/src/login_lock.rs`) so it never overlaps an account switch or a token refresh, both of which rewrite `~/.claude.json` under Claude Code's locks. It runs without `CLAUDE_CONFIG_DIR` (the user's own `~/.claude`), which is the folder every terminal uses whichever account is in use.

Checks do not run `claude mcp get`: measured, it starts the registered server as a health check, so `uvx` may download and run a package during what the user was told is a read-only check. The check reads the top-level `mcpServers` of `~/.claude.json` inside the same lock instead. Only entries equal to what AccountSwitch wrote leave that reading, so no secret of the user's does. The `claude` install item runs inside the same lock, because `install.ps1` ends by running `claude.exe install` and **verify** whether that step writes `~/.claude.json` (#1).

Removing the old connections, after the user confirmed: inside the lock the file is read again, and the entries that are still exactly AccountSwitch's are saved to `~/.claude/backups/accountswitch-mcp-<time>/claude.json` before the first `claude mcp remove -s user <name>`. If the file cannot be understood or the backup cannot be written, nothing is removed. A failed removal ends the item `failed` (`MCP_FAILED`); a retry takes what is left. The output of `mcp` commands is never logged. To put one back: `claude mcp add-json -s user <name> <json>` with the entry from the backup.

Codex CLI's are handled the same way but with no lock: an account switch changes only Codex's `auth.json` (measured with codex-cli 0.163.0 in a scratch `CODEX_HOME`). Their tables are saved to `codex-config.toml` in the same backup folder, then `codex mcp remove <name>` takes them out; it leaves the other tables and the comments as they are (measured with 0.170.0). An entry that a project leans on is not among them (3.3); the projects are read again right before the removal.
