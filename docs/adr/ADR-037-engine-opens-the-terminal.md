# ADR-037 The engine opens the terminal; the desktop shell only picks the folder

Status: accepted, 2026-12-15 (#292, SPEC 4). Amends ADR-005.

## Context

터미널 열기 was built twice: in the Windows shell (`CliLauncher.cs`, C#) for the desktop window, and in the engine (`src/core/launcher/launcher.ts`) for the browser. Both had to find the program, build the fixed command line and clean the environment the same way, and only the engine's copy had tests. Paseo 열기 already worked the other way: the shell shows the folder dialog and the engine does the rest.

## Decision

- The shell only shows the folder dialog and hands the folder back to the page (`launcher.picked`), for a terminal as for Paseo. The page sends it to `POST /api/v1/launcher/open`, which finds the program and opens the terminal.
- The shell lets the next window take the foreground (`AllowSetForegroundWindow`) before it answers, because the terminal is now started by the engine.
- The terminal gets the engine's `PATH`, which setup rebuilds from the registry (SPEC 3.5), instead of one the shell rebuilt at each press.

## Consequences

- One launch, with tests; `CliLauncher.cs` is gone.
- A program installed outside the app after the last setup check is still found when it lies in a known install folder, but a folder added to `PATH` by such an installer reaches the terminal only after the next setup check or a restart of the app.
- ADR-005's "recent folders (up to 8)" was already gone (SPEC 4: the dialog remembers where it was last used).
