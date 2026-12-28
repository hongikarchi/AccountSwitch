# ADR-057 The key store in the Rust engine: its cryptography, DPAPI and site addresses

Status: accepted, 2026-12-28 (#440, part of #389). What the store is and how its file looks: SPEC 8 and ADR-026, unchanged.

## Context

Whoever goes on with the other engine, forward or back, must find every key and login still there. So the file, its AES-256-GCM and the way the system keeps the store's key are given. What was open is with what the Rust engine does each. It may bring no C compiler into the build, and nothing home-made where a value is sealed.

## Decision

- **AES-256-GCM: the crate `aes-gcm`** of the RustCrypto project, without its defaults. Pure Rust, maintained, audited by NCC Group, and it uses the AES instructions of the processor where there are any. 17 packages.
- **DPAPI: `CryptProtectData` and `CryptUnprotectData` of Windows, called directly** in `native.rs`, the one file that may. `ProtectedData.Protect` of .NET, which today's engine reaches through PowerShell, is a wrapper around the same two, so each opens what the other sealed. The store's key no longer passes through another program, and a save no longer waits for PowerShell to start.
- **The keychain of macOS: `/usr/bin/security`, as today**, with the command on standard input. The system's own functions would make the item belong to the engine, and the shipped reader, which runs `security`, would then have to ask the user.
- **Site addresses: the crate `url`**, which reads them by the same standard as `new URL` of JavaScript. A shorter check of our own would decide differently about what is `github.com`: `https://github。com`, `https://%67ithub.com`. 28 packages, nearly all of them the Unicode tables for names of hosts. An older table set (`idna_adapter` 1.1) would add 12 and make the program larger, so the default stays.
- **Requests ask the system for the key beside each other, as today, but an answer from before a new key is not remembered.** Today a slow one could put an emptied store's old key in the place of the new one.
- **A network folder that is away is not an empty store.** Rust calls both "not found", Node only the second. Taken for the same, the next save would write over every key once the folder is back.
- **The end**: a change that is being written is finished; one that comes later waits until the process is gone, and its page is told nothing.

## What differs from today's engine

The answers and the files are compared by `tests/secret-store-engines.test.mjs`. What it leaves out, because the two differ:

| What | Today's engine | The Rust engine |
|---|---|---|
| A PC on which PowerShell is blocked | cannot save | saves; the shipped reader still cannot open it there |
| `secrets.json` is a link | puts a file in its place | refuses to save (ADR-055) |
| Another program holds the file | refuses at once | tries for a second (ADR-055) |
| A request with half a character (`\ud83d` alone) or bytes that are no UTF-8 | stores U+FFFD | refuses it (400) |
| A hint whose last four units cut an emoji | shows half of it | shows U+FFFD |
| `https://xn--.com`, a name that no host can have | takes it | refuses it (`SECRET_SITE_INVALID`) |
| A sealed value changed by hand into a base64 that only Node reads (spaces, `-` and `_`, no `=`) | opens it | says that it cannot be opened |
| `0` or `false` written by hand as a description or a site | leaves it out | shows it |

## Consequences

- 45 more packages in `Cargo.lock`, none with C code.
- As long as the Node engine is the way back (ADR-060) the known entries, the reserved names and the checks are in both engines, and a change of one is made in both; the comparison fails otherwise.

## Rejected

- **`ring`, `aws-lc-rs`, `openssl`.** They need a C compiler or an assembler.
- **The cryptography of the system.** Windows has AES-GCM in CNG; macOS offers it only to Swift (CryptoKit). Two ways to seal, with `unsafe` in one and a Swift part in the other, for one format.
- **DPAPI through PowerShell, as today.** It starts a program with the key in its pipes, and fails where companies block it.
