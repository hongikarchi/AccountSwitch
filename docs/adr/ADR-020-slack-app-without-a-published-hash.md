# ADR-020 The Slack app installs without a hash from its publisher: winget only on Windows, a signature check on macOS

Status: accepted, 2026-12-10 (#92, SPEC 3.3 and 3.12). Follows ADR-002 and ADR-016. The two exceptions below were decided by the agent under the user's instruction to choose the safest honest route, and are reported to the user.

## Context

- The user wants the 설치 tab to install the Slack desktop program too, on Windows and macOS: Claude Code reaches Slack without it, a person does not.
- ADR-002 and SPEC 3.3 let the engine run a download only after it matches a SHA-256 that its publisher states. No such value is computed from a download.
- Slack states no hash for its desktop installers. Read 2026-12-10: its download pages, "Deploy Slack for Windows", "Deploy Slack for macOS", and `https://slack.com/api/desktop.latestRelease`, which answers a version and an address only. The one verification Slack documents is package signatures for Linux.
- What does exist:
  - winget's manifest of `SlackTechnologies.Slack` (4.53.304) has a `Scope: user` installer, `SlackSetup.exe --silent` from `downloads.slack-edge.com`, with `InstallerSha256`, which winget checks.
  - On macOS Slack signs the disk image with its Developer ID (team `BQR82RBBHL`) and Apple notarizes it. Measured on the 4.53.304 image, read only: `codesign --verify --strict` with a requirement for that team and `notarized` exits 0, exits 1 on a copy with four bytes changed, and exits 3 for another team.
- Many PCs already have Slack, from Slack's installer, an MSI, the MSIX package or a store.

## Decision

- **One item, `slack-app`, "Slack 프로그램"**, first in the Slack group, depending on nothing. `slack-plugin` does not depend on it. (Since #113 it is the group's only item: the plugin item was withdrawn, ADR-019.)
- **An existing Slack is left alone**, whatever its version or source. The check only looks for it: two program paths and the MSIX package's per-user folder on Windows, `Slack.app` in either applications folder on macOS.
- **Windows: winget only.** `SlackTechnologies.Slack --scope user`, no elevation. There is no installer of our own behind it, because there is no hash to hold it to. When winget is missing or fails, the item ends `needs-user` with the link to Slack's download page.
- **macOS: Slack's own disk image, held to its signature instead of a hash.** The address comes from Slack's release lookup and must have the one expected shape on `downloads.slack-edge.com`. Before the image is attached, `/usr/bin/codesign` must accept it under a requirement that names Apple's Developer ID chain, Slack's team id and notarization. Then it is handled as Paseo's image: `Slack.app` goes to `~/Applications`, no password. Slack's own deployment article says a Slack there updates itself without special permissions.
- **Never started, never stopped.** A Slack that runs while the check found none ends the item `needs-user`.
- **Its being there does not put the Slack group in use.** Otherwise every PC with Slack would get the Claude Code plugin from 전체 설치, and the plugin is a choice of its own (ADR-019). **Withdrawn with the plugin item (2026-12-10, #113):** with one item in the group the rule had no purpose, and the group follows SPEC 3.2 like any other.

## Consequences

- On a Windows PC without a working winget (Windows Sandbox, some managed PCs) the item cannot install and says so with a link. This is the price of not running an unverifiable installer.
- The macOS check is weaker than a hash in one way: it accepts any image Slack signed and Apple notarized, not one named file. It is stronger than no check, and it is the check macOS itself applies to a download. A compromised Slack signing key defeats it, as a compromised publisher defeats a publisher's hash.
- The team id lives in the manifest. If Slack changes its signing identity the item refuses to install until the manifest and SPEC change together; that is the intended failure.
- If Slack starts publishing hashes, both exceptions should go: a fallback on Windows and a hash on macOS.
- A Slack that an administrator installed into a folder of their choice on Windows is not seen, and the item would offer an install next to it.
- Not run for real: every step ran against fakes; the signature check ran for real on one downloaded image. The first real installs on both systems are the user's (#92).
