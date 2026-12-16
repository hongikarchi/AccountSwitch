# ADR-039 Retire modeling MCP connections

Accepted 2026-12-16 (#318). Supersedes the MCP decisions of ADR-003 and ADR-013 and the modeling registrations of ADR-033.

The rhinomcp tray inherited open file handles, blocking saves. Keeping a bridge per conversation also consumed memory when idle (#307). The Windows sender and listeners in ADR-038 handle whole steps without those bridges (#313).

Use fast control and the existing one-shot commands (SPEC 3.11). Keep the Rhino file warning and the prohibition on killing applications. Retire the startup workaround with the plugins, only after a separate press and backup (SPEC 3.3 and 3.8). Project owners can review registration changes in their own repository. Design System still uses MCP.
