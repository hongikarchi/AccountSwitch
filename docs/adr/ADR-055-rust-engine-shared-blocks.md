# ADR-055 What the parts of the Rust engine share: HTTPS, JSON, files, the login lock

Status: accepted, 2026-12-28 (#437, part of #389). What each file promises is at its head, in `src/engine/src/`.

## Context

Accounts, connections, keys and the setup move to the Rust engine at the same time (#438 to #441). Three things touch logins and must not be made twice: asking a service, rewriting a file that belongs to Claude Code or Codex CLI, and letting only one thing change a login at a time. A mistake in one of them signs people out.

## Decision

### HTTPS: `ureq` with the TLS and the certificates of the system

- **`ureq` 3 without its defaults, with `native-tls`**: Schannel on Windows, Secure Transport on macOS. One question, one answer, on the thread that asks; no connection is kept.
- **Certificates: those of the system, and those in the file that `NODE_EXTRA_CA_CERTS` names.** Today's engine trusts the list built into Node and that file, and does not look at the system's store unless `NODE_USE_SYSTEM_CA=1` is set (measured with Node 26; the default of Node 24, which is installed, is documented as the same). So a company proxy whose certificate is only in the Windows store fails today and works with this. The named file still works: when the system refuses a certificate, a second handshake trusts that file alone. The refusal comes before a byte of the question is sent to that address, so no POST is sent twice.
- **Proxy variables count only with `NODE_USE_ENV_PROXY=1`**, as today, and the same ones: `HTTPS_PROXY`, else `HTTP_PROXY`, and `NO_PROXY`. `ureq` has its own way to read them, which takes `ALL_PROXY` first and goes past a SOCKS proxy to the service; it is not used. A SOCKS proxy in one of the two is an error.
- **Redirects**: a GET follows up to 20, and the login goes along only to the same host name, never from `https` to `http` (`fetch` also asks for the same port). **A POST follows none.** `fetch` would send a refresh token on to wherever a 307 points; the services do not redirect these.
- **The time limit is for the whole exchange**, and a refusal (4xx, 5xx) is an answer, not an error. After an error the service may have got the question: whoever sends a refresh token has to reckon with that.
- **Connecting has 5/8 of that limit** (2026-12-31): 5 of the 8 seconds of a renewal. The services have two or four addresses, and `ureq` tries one after the other. It splits one time among them, each later one having half of the one before, and the TLS handshake is in the same time (`timeout_connect`; read in the source of 3.6.1). Without a limit of its own that time is the whole one: with the first of two addresses dead 5.3 of 8 seconds were gone, with two of four 6.4. Now it is 3.3 and 4.0. A smaller share would leave the third of four addresses less than a second for its connection and the handshake. It also means that a connection which took longer never gets a refresh token: 3 seconds stay for sending it and for the answer that holds the new one, less what the lookup of the name took, which comes before and is not in this share.
- `NODE_TLS_REJECT_UNAUTHORIZED=0` is not honoured.

### JSON: keys keep their order, numbers their digits

`serde_json` with `preserve_order` and `arbitrary_precision`, read and written through `json.rs`. What comes out is byte for byte what `JSON.stringify` gives, with these differences. All but the last two leave the file nearer to what it was:

| In the file | Today's engine writes | The Rust engine writes |
|---|---|---|
| `1.0`, `0.10`, `-0`, `1e-3` | `1`, `0.1`, `0`, `0.001` | as it was |
| `1e3`, `1E+3` | `1000` | `1e+3` |
| more digits than JavaScript holds: `12345678901234567890` | rounded: `12345678901234567000` | as it was |
| `1e400` | `null` | `1e+400` |
| keys that are whole numbers: `{"b":1,"2":2}` | first, in order: `{"2":2,"b":1}` | in their place |
| more than 127 levels in each other | as it was | the file is refused and not written |
| an object whose first key is `$serde_json::private::Number` | as it was | a number: the crate uses this name itself |

- Half a character (`\ud83d` alone), which JavaScript leaves when it cuts a text, cannot be in a Rust text. `json.rs` keeps it as a sign that Unicode reserves, and writes it back as it was.
- A key is taken out with `shift_remove`. `remove` would put the last key into the gap; `src/engine/clippy.toml` refuses it.
- `tests/helpers/engine/json-forms.json` holds the forms. `tests/json-forms.test.mjs` shows that JavaScript does what it says, a test in `json.rs` that the Rust engine does.

### Files: whole or untouched

`write_whole` writes a new file beside the old one, waits until it is on the disk, and renames it. On macOS only this user can read it; on Windows it has the permissions of its folder, as today. On Windows the rename is tried again for a second while another program holds the file. Today's engine does this for some files and in several ways; no program and no clean-up looks for the names of its temporary files, so there is one way now. A link is refused: renaming would put a file in its place. Today the default login refuses one too, the setup writes to what it points to, and the rest replaces it.

### The lock: one line for each service

`login_lock::hold(provider)` is `DefaultLogin.exclusive` of today's engine (SPEC 3.7) as a place of its own, because the setup, which is not part of the accounts, takes it for Claude Code. Who waits gets it in the order they came; waiting can be cancelled; it is given back when the holder ends, also by an error, and on any thread. It holds within one engine. A program that `running.rs` had to end is gone before its caller goes on, on macOS too, where today it is only asked to end: otherwise it could still write after the lock is given back. The file locks of Claude Code are apart from it, and come with the accounts.

## Consequences

- 45 more packages in `Cargo.lock`, of which a Windows build takes about 20. On Windows the engine grows from 3.18 to 3.64 MB once a part asks a service; until then the linker leaves the client out (3.21 MB). Nothing needs a C compiler.
- **Secure Transport on macOS knows TLS 1.2 at most**, as does Schannel on Windows 10. A service that ends TLS 1.2 would be out of reach; the way out is another TLS in `ureq`, behind the same function.
- Windows can fetch a root certificate that it has not needed before. That is the system's own work, and the time limit is only looked at after it.
- Seven hosts of the services answered the new client as they answer Node (28 December 2026, with no login). One question of about 180, to `chatgpt.com`, got no answer within 20 seconds. It did not happen again, nor in 600 questions to a service on the same computer; why is not known. A part has to live with an error, as today.

## Rejected

- **`rustls` in place of the system's TLS.** Its own certificates, or one more crate for the system's; a C compiler or an assembler for its cryptography; a larger program (8.8 against 7.0 MB in the probe of the plan).
- **`reqwest`.** It brings an async runtime for one question at a time.
- **WinHTTP and NSURLSession by hand.** Two clients to write, with `unsafe` in both.
- **Reading JSON into fixed types.** What this app does not know of would be lost from other programs' files.
- **Rounding numbers and moving keys as JavaScript does.** It would be more code to lose what the file holds; whoever reads JSON takes either form.
