# ADR-040 Withdraw Slack

Status: accepted, 2026-12-16 (#346). Supersedes ADR-019 through ADR-022.

The user does not use Slack. Withdraw the desktop installer, shared skill and global Slack rules on both platforms. Applying AI settings or running developer sync retires the skill under [SPEC 3.11](../spec/03-11-ai-settings.md).

Installed apps, stored keys, project files, MCP registrations, plugins and posted messages stay untouched. Old setup results can remain in setup-state.json without adding catalog items.
