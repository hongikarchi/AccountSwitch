# ADR-038 One step per request to an open Windows host

Accepted 2026-12-16, #313. Extends ADR-033.

Repeated process startup and per-property COM calls dominated the measured time.
Keep one listener per running instance, not one bridge per agent. The Rust
sender reads per-user discovery records, checks the server PID and sends a
whole step. Local Windows pipes use an owner-only user SID allow list and
reject remote clients. No TCP, bearer token, global MCP change or agent daemon.
Any process running as that user can execute code in a connected host. This
is not a sandbox. Edited or untrusted scripts require the same care as a local
command. Existing third-party listeners retain their own security properties.

Use the host main thread and serialize calls. A lost reply does not mean
the request failed to run. Only absence before submission permits the old
route. See SPEC 3.3, the wire contract and the app-control skill.
