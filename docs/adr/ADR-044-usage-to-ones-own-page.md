# ADR-044 The app sends the use of its accounts to the user's own page

Status: withdrawn, 2026-12-26 (#362); accepted, 2026-12-25. The user does not need it: when the account in use runs short, the AI says so in the chat, the user names the account to change to, and the AI has AccountSwitch switch (ADR-042). It was taken out before any release had it, so SPEC 2.7 and the code below are gone and nothing is left to clean up. Two rules that came with it stay, for old numbers in auto switch (SPEC 2.2) and for a clock put back (SPEC 2.3).

## Context

The accounts are used on several computers, and which one is close to a limit can only be seen at each of them. The user wants to see all of them on the phone. The user's own project-manager has a private page for that. Until now AccountSwitch sent nothing about its accounts anywhere except to the providers themselves, and its server listens on `127.0.0.1` only.

The form of the calls, their limits and their errors were settled with the receiving side in #362. This record is about the choices left to the app.

## Decision

- **The computer sends; nothing reaches in.** The app's server stays on `127.0.0.1`. Each computer calls the address its user typed.
- **Off until connected, on each computer.** A one-time code from the receiving page, typed into the app, is exchanged for a key of this computer. The key can replace this computer's state and delete it, nothing else.
- **The report is built key by key** from the profiles and the usage rows, never by copying a row and taking fields out. A field added to the rows later cannot get out by itself. A test holds the exact set of keys.
- **The numbers come from the usage service everybody asks** (SPEC 2.3). Every five minutes the sender asks it, and its memory decides whether a provider is read: after three minutes for the account in use, after an hour for the others. The limit of Claude's address counts an account's reads on all computers together, and the computer where an account is in use sends its fresh numbers. For this the usage service takes how old the numbers of the other accounts may be. Auto switch does not go by such old numbers (SPEC 2.2).
- **The key and the address are sealed as one value**, by the 키 store's own sealing, in `usage-report.json`. The store got three methods for a value kept apart from its entries. They use a fixed name no entry can have, so they cannot open an entry of the 키 tab.
- **The system's protection is tried before the code is spent.** The store key is made and protected first. Where that fails, the code is still good.
- **A redirect ends the sending.** Following it would hand the key to an address the user never typed.

## What it does not protect against

- **Whoever made the code sees the use.** The app cannot tell whose code it is. The screen says to enter only one's own.
- **Any program that runs as this user** can open the sealed file as the app does, and can call the app's server (ADR-042). The key it would get can only change what the page shows for this computer.
- **The receiving server** knows the names the user gave the accounts and the computer, and when the app runs.
- **A name that is somebody's name.** Only mail addresses are taken out of names.
- When 연결 끊기, or connecting again, cannot reach the earlier receiver or open the earlier key, the last figures stay there until the computer is cut off there.

## Consequences

- While connected, a computer whose window is hidden reads an account up to 12 times an hour where it is in use and once an hour where it is not. Claude's address allows about 30 an hour per account, from all computers together. Five computers with the same accounts, one of them using an account: 12 + 4 = 16. Two using the same account: 24 + 3 = 27. From three on it is more than 30 (36 + 2 = 38), and an open window reads up to 20 times an hour by itself, as before.
- A change takes up to about six minutes to be sent: the look comes every five minutes, on a clock of one minute. For an account in use on no connected computer it takes up to about an hour.
- A new field needs a change of the form on both sides, of SPEC 2.7 and of the test.
- On macOS the sealing is tried only against a stand-in `security`, as in SPEC 8.2.

## Rejected

- **An entry in the 키 tab.** Agents read that store by name, and this key is for the app alone.
- **Sending from the page.** A hidden window may stop its timers, the page's rules let it call only its own server, and the page would hold the key.
- **Sending only what the window or auto switch happened to read.** It costs no read, but the page on the phone would show old numbers just when nobody sits at the computer.
- **Reading every account every five minutes.** Five computers with the same accounts would read each one 60 times an hour.
- **A longer time between the looks at the account in use**, such as 15 minutes: fewer reads, but a limit of five hours can fill within that time.
- **Filling in the system's name for the computer.** It often holds a person's name.
- **Following a redirect within the same site.** Which addresses belong to one owner cannot be told from their names.
