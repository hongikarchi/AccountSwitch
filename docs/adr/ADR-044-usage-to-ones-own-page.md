# ADR-044 The app sends the use of its accounts to the user's own page

Status: accepted, 2026-12-25 (#362, SPEC 2.7). Uses the sealing of ADR-026 and the words of ADR-042's `list --json`.

## Context

The accounts are used on several computers, and which one is close to a limit can only be seen at each of them. The user wants to see all of them on the phone. The user's own project-manager has a private page for that. Until now AccountSwitch sent nothing about its accounts anywhere except to the providers themselves, and its server listens on `127.0.0.1` only.

The form of the calls, their limits and their errors were settled with the receiving side in #362. This record is about the choices left to the app.

## Decision

- **The computer sends; nothing reaches in.** The app's server stays on `127.0.0.1`. Each computer calls the address its user typed.
- **Off until connected, on each computer.** A one-time code from the receiving page, typed into the app, is exchanged for a key of this computer. The key can replace this computer's state and delete it, nothing else.
- **The report is built key by key** from the profiles and the usage rows, never by copying a row and taking fields out. A field added to the rows later cannot get out by itself. A test holds the exact set of keys.
- **The numbers come from the usage service everybody asks** (SPEC 2.3). Every five minutes the sender asks it, and its memory of three minutes decides whether a provider is read. The account modules are unchanged.
- **The key and the address are sealed as one value**, by the 키 store's own sealing, in `usage-report.json`. The store got three methods for a value kept apart from its entries. They use a fixed name no entry can have, so they cannot open an entry of the 키 tab.
- **The system's protection is tried before the code is spent.** The store key is made and protected first. Where that fails, the code is still good.
- **A redirect ends the sending.** Following it would hand the key to an address the user never typed.

## What it does not protect against

- **Whoever made the code sees the use.** The app cannot tell whose code it is. The screen says to enter only one's own.
- **Any program that runs as this user** can open the sealed file as the app does, and can call the app's server (ADR-042). The key it would get can only change what the page shows for this computer.
- **The receiving server** knows the names the user gave the accounts and the computer, and when the app runs.
- **A name that is somebody's name.** Only mail addresses are taken out of names.
- When 연결 끊기 cannot reach the receiver, the last figures stay there until the computer is cut off there.

## Consequences

- While connected, a computer whose window is hidden reads each account up to 12 times an hour that it would not read otherwise. That is under the limit of about 30 an hour of Claude's address.
- A change takes up to about six minutes to be sent: the look comes every five minutes, on a clock of one minute.
- A new field needs a change of the form on both sides, of SPEC 2.7 and of the test.
- On macOS the sealing is tried only against a stand-in `security`, as in SPEC 8.2.

## Rejected

- **An entry in the 키 tab.** Agents read that store by name, and this key is for the app alone.
- **Sending from the page.** A hidden window may stop its timers, the page's rules let it call only its own server, and the page would hold the key.
- **Sending only what the window or auto switch happened to read.** It costs no read, but the page on the phone would show old numbers just when nobody sits at the computer.
- **A longer time between the looks**, such as 15 minutes: fewer reads, but a limit of five hours can fill within that time.
- **Filling in the system's name for the computer.** It often holds a person's name.
- **Following a redirect within the same site.** Which addresses belong to one owner cannot be told from their names.
