# ADR-049 In the tray on Windows the page knows it is hidden and gives memory back

Status: accepted, 2026-12-26 (#407, SPEC 2.5).

## Context

A page out of sight asks the server for the use once a minute and for nothing else (SPEC 2.5, #394). On Windows this did not happen in the tray: 54 requests a minute went on, and the web view kept about 80 MB, more than the server.

`Form.Hide()` does not tell the controls in the window that they are hidden; Windows Forms passes on only that a window shows. WebView2 goes by its control, so the page went on believing it was seen. Minimized, WebView2 notices by itself.

## Decision

- **The shell tells the control after the window has gone.** Told before, or while the window hides, the page leaves first and the window stands empty for a moment.
- **`MemoryUsageTargetLevel` is Low while the window is hidden**, and Normal when it is shown. Microsoft means it for an app whose page has to go on working. It is set at a start in the tray too.
- **The page is not suspended.** The server reads the use and renews the logins of unused accounts when the page asks for it, unless auto switch is on. A suspended page would stop that. It would also stop following a sign-in, an install, a repair of Claude Code or the connecting of a service; those run in the server and would go on, but the page would only catch up when opened. Messages between the page and the shell would wait too.

## What it costs

Measured with WebView2 159 on one PC, with a scratch data folder. Memory is the private working set of all the web view's processes, one minute after hiding.

| In the tray | Requests a minute | Memory | Opened and drawn |
|---|---|---|---|
| Before | 54 | 81 to 84 MB | 0.05 s |
| Told that it is hidden | 1 | 80 MB | 0.05 s |
| **Told, and Low** | 1 | 27 MB | 0.05 s |
| Told and suspended | 0 | 9 to 11 MB | 0.05 s |
| Web view closed, made again when opened | 0 | 0 MB | 0.9 to 1.0 s |

- While a sign-in runs the hidden page asks for it about 30 times a minute, as SPEC 2.5 has it: every second there, every two here, because the browser slows the timers of a hidden page.
- With Low it creeps up again to 30 to 40 MB within seven minutes, and to 46 MB while the page follows a sign-in.
- What Low gives back is not freed, only handed to Windows, which may write it to the disk: the memory reserved stays at about 200 MB, and only closing the web view frees that.
- The first fresh answer after opening comes sooner than before, because the page reads at once when it is shown.
- After five minutes at rest it opened as fast. Not measured: opening on a computer so short of memory that Windows had written the page to the disk.

## Rejected

- **Suspending** (`TrySuspendAsync`): for what it stops, above. Microsoft advises against using it together with the memory level, and together they gave nothing more.
- **Closing the web view** and making it again: it frees everything, but opening takes about a second instead of being there at once, the page starts anew, and the minute reading stops. It is the user's choice, not taken here.
- **Low when minimized too:** the page already rests there, and a minimized window is opened again soon.
