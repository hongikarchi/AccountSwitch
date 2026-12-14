# ADR-004 CAD (ZWCAD, AutoCAD) is not in 0.3.0; when added, only live-application control

Status: accepted, 2026-11-06. Amended 2026-12-14 (#8): ZWCAD is in, see the end; AutoCAD stays out.

## Context

The user's office uses ZWCAD. Drawings depend on external references, dimension styles, blocks with attributes and dynamic blocks, layouts and viewports, and annotative scales. Regenerating DWG or DXF files (for example with ezdxf, plus ODA conversion for DWG) can lose or damage these when drawings are shared with other offices.

Research (2026-11-06): AutoCAD (full) and ZWCAD Professional expose COM, so one Python bridge can drive both; ZWCAD Standard and AutoCAD LT expose LISP only. Autodesk's own AutoCAD MCP works only with Autodesk Assistant, not Claude Code. Community MCP servers are early-stage single-author projects; the most used COM-based one supports AutoCAD, ZWCAD and GstarCAD but has no xref or layout tools. No CAD application is installed on the development PC.

## Decision

- 0.3.0 ships without a CAD group.
- When added, CAD support controls the running application only (the application saves the drawing). No file regeneration of shared drawings.
- Safety defaults when added: work on a copy, no automatic save, every arbitrary command or LISP execution needs approval, server pinned to a reviewed commit, stdio only.

## Next

The office uses **ZWCAD Professional** (user, 2026-11-06), so the route is COM (ProgID with version, e.g. `ZWCAD.Application.2025`, **verify**), and a COM-based server that targets both AutoCAD and ZWCAD is the first candidate. Test on a PC with ZWCAD: connection and ProgID, Korean layer and text names, and whether an edited drawing opens unchanged in a partner's AutoCAD (xref paths, dimension overrides, annotative scales, dynamic block states).

## Amendment, 2026-12-14: ZWCAD through `zwcad-mcp` (#8)

This replaces "0.3.0 ships without a CAD group", the safety defaults and "Next" above. Still in force: only the running application is controlled, the application saves the drawing, no shared DWG is regenerated, stdio only.

**Decided by the user.**

- 2026-11-24: CAD is controlled by talking, with light safety only. The defaults above (a copy only, no save tool, approval of every command) are dropped, because they leave nothing to do and only add errors. What stays is: save only when the user says so, and check that ZWCAD's backup files are on.
- 2026-12-14: the connection goes only into the projects that use it, like Rhino's and Blender's (ADR-033). The existing server `zwcad-mcp` is used, at 1.2.1. Whether to write our own is decided after real use.

**Measured.**

- 2026-11-24, ZWCAD 2023 Professional, Korean: attaching to the running ZWCAD works, Korean layer and text names read and write correctly, and a drawing that was open stayed as it was.
- 2026-12-14, the source of 1.2.1 (read, not run in place): it sends nothing. It talks to ZWCAD over COM and to the client over stdio. Versions 1.3.0 and 1.4.0 send usage events to ZWSOFT unless `TELEMETRY=0`. 1.2.1 does not read that variable, so it is not set; a test asks for it as soon as the pin moves.
- The same source: ZWCAD is started by the launch tool, by `open` unless `launch_if_needed` is false, and possibly by the tools for ZWCAD Mechanical. `close` saves unless told otherwise.
- The release, the COM registration and the saved `ISAVEBAK` can all be read from the registry, with ZWCAD closed.

**Decision.**

- The 설치 tab has a ZWCAD card and group with one item, a check (SPEC 3.3). There is nothing to install: ZWCAD is a paid program the user installs, and the server comes through `uvx`, which the base group brings. It registers no connection.
- The rules for working in a drawing live in the global rules and the `mcp-in-project` skill (SPEC 3.11), not in a restriction of the server.
- **A user-scope `zwcad` is the user's, even when it is exactly `uvx zwcad-mcp@1.2.1`.** No released version of AccountSwitch wrote it; the user registered it by hand for the trial of #8. So 정리 neither shows nor removes it, as ADR-033 says. Counting it as ours would make the same content mean two things and would remove something a person set up on purpose. Its owner removes it with `claude mcp remove zwcad -s user` and `codex mcp remove zwcad`, after the projects that use ZWCAD have their files.

**Not known yet.** Whether an edited drawing opens unchanged in a partner's AutoCAD (xref paths, dimension overrides, annotative scales, dynamic block states); whether ZWCAD Standard registers the COM name although it cannot be controlled; releases other than 2023; the versions of the server's own dependencies, which it does not pin.
