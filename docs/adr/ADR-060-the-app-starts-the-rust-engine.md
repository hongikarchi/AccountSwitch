# ADR-060 The app starts the Rust engine, and the Node engine is the way back

Status: superseded in part by ADR-064, 2026-12-31 (#443): the Node engine is gone, and with it the choice, the fall-back and the comparison. Still true: when an engine is started again and how long it may take, the 6 seconds at quit, and the count of signed-out accounts. Was accepted on 2026-12-28 (#442, part of #389). Since ADR-062 there was no setup process either.

## Context

The Rust engine does everything the Node engine does, the setup by starting it (ADR-059). Installed copies update by themselves within hours. A fault that shows only on some computers would leave people without the app, or sign their accounts out, before a new version is out. A refresh token works once, so two engines on the same logins are the one thing that must never happen.

## Decision

### Both engines are installed, and the window program chooses

- **The Node engine is there anyway**, because it does the setup. As the way back it costs nothing more than the rule that starts it.
- **The rule is in the window program**, not in an engine: only it sees that an engine is missing, was taken by a virus scanner, or ends. It is the same in C# (`EngineChoice.cs`) and in Swift (`EngineChoice.swift`), free of windows and processes, so that each can be tested without an app.
- **At once when the engine gives no address, after three more starts when it ends later.** An engine that never came up has done nothing to a login. One that ran for hours and ended may have met something that passes.
- **An engine that hangs at its start has 30 seconds.** Its own waits at the start are 8 seconds together (SPEC 2.5: 3 for the permissions of the data folder, 5 for asking who listens on a port); the rest is for a computer that is very busy, or a virus scanner that looks at a new file. Then it is ended as at a quit, not at once by force: it could be at a renewal, whose answer holds the only login that still works. The Node engine has no limit, because nothing would come after it. Neither the 30 seconds nor the 15 that it gets to end go on while the computer sleeps, so waking up does not end an engine that was just starting: since Windows 8 the timers of .NET and the wait for a process leave that time out, and so does the clock that the Mac app uses.
- **The fall-back lasts until the app is quit** and is not written down: the next start, often the next version, tries the Rust engine again. Only the user's own choice stays, as an empty file in the data folder that a person can also make or delete by hand when the app does not open.
- **An engine is started only when the process before it has ended**, after 15 seconds by force. If even that does not end it, nothing is started.
- **When the uninstall restore is refused by the Rust engine (exit code 1), the Node engine is not asked.** The Rust engine refuses a login that it cannot reach; the Node engine takes it for one that is not there (ADR-056) and could write over it. It is asked when the first one is missing, crashes or hangs.
- **When neither engine can read the list of accounts** both end before their address, and the window shows the last line of the second. So both end with the same Korean sentence.

### 6 seconds for a running command at quit, not 10

Under the Rust engine the shell's 15 seconds hold two things one after the other: 9 for the parts, the setup among them, and up to 5 for the programs that `running.rs` still has to end. That is 14. With 10 seconds for the command the setup would need 12.5, and the whole 17.5: the shell would kill the engine, and perhaps a renewal that was being written with it. Doing the two at the same time would end programs that a part still waits for.

The user was asked before and chose to end. The installs of the setup take from many seconds to minutes, so 4 seconds more would seldom save one, and an installer with administrator rights cannot be ended and goes on by itself either way (SPEC 3.4).

### A setup process that hangs with the login of Claude Code

While it has the lock of SPEC 3.7 no account can be switched. The engine asks it for a sign of life every 20 seconds, with the question it uses anyway for what is to outlive the process. After three that stay without an answer it ends the process, and the lock is free. A command that takes long does not count as hanging, because Node answers while it waits for one. Without the lock nobody waits but the page that asked, so nothing is looked at then.

### Accounts that are signed out after the update

The thing to fear is an update that signs people out without a word. The engine counts the signed-out accounts from the files at its first start, before it renews anything, and again once the services have been asked. When there are more, the page says both numbers. No earlier version wrote such a number down, so the one from before is what the files say, and it cannot tell:

- a login that a service had already refused before the update: its files look signed in, so it counts as new;
- a login that is refused after the second count: it shows at its own row, as always.

Only the two numbers are kept, in `signed-out.json`.

### Comparing the engines on a person's own data without a risk

`scripts/compare-engines.mjs` (PLAN 2). A second engine that is started on real logins renews them, and signs the accounts out of the first. So neither engine is started on them:

- The script reads the files once and gives each engine a copy of its own. In the login files of the copy every text is x but the mail address, the plan and the readable part of an ID token, whose signature is x too. There is nothing in them that a service would take.
- The list of accounts and the stored keys are copied as they are, the keys still encrypted. Both engines open them on this computer to say which keys there are. The option of the Rust engine has no server and the store of the Node engine asks nobody, so a key goes nowhere.
- The Rust engine has two options that only print what the page would get, before any server, thread or question to a service. They refuse every folder but such a copy, so nobody can point them at a real one by mistake.
- The code of the Node engine runs in the script itself, with a `fetch` that refuses.

## Measured

Windows 10, 28 December 2026, the release build, six invented accounts, services that answer over TLS on the same computer, the page open for 40 seconds:

| Private memory | At the start | Most   | After 40 s |
| -------------- | ------------ | ------ | ---------- |
| Rust engine    | 1.3 MB       | 3.3 MB | 2.8 MB     |
| Node engine    | 51 MB        | 57 MB  | 47 MB      |

The setup process takes 36 MB more while it is there (#438).

## Consequences

- What accounts, connections and keys do is changed in both engines for as long as the way back is there. The tests ask both.
- The installer grows by the Rust engine, about 5 MB before it is packed.
- On a computer where a virus scanner takes the Rust engine away, the app goes on with the Node engine at every start. Only the error log says so, and the memory.

## Rejected

- **The Node engine installed again only when it is needed.** It would have to be fetched in the moment when the app does not run.
- **Falling back by an update.** A new version takes hours to arrive, and none arrives while the app does not start.
- **Writing the fall-back down.** One bad start, as while Windows installs updates, would keep a computer on the old engine for good without anybody knowing.
- **Letting the page change the engine.** It is not there when it is needed most.
- **Having the first start of the new version ask the services who is signed in.** It would ask with the logins of all accounts at once, only for a number.
