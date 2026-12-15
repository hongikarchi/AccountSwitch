# ADR-036 The global rules say how short replies are, how much code to write, and how reports look

Status: accepted, 2026-12-15 (#288). Follows ADR-035; changes only `setup-content/claude/CLAUDE.md`, which AI settings copy to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (SPEC 3.11). No behaviour of the app changes.

## Context

The user found replies wordy and defensive: caveats and process narration nobody asked for, and so much prose that a decision was slow. Code changes sometimes grew past the request. Reports had no rule for when a diagram or an HTML page fits.

Ready-made rule packs exist:

| Source | What it gives | Measured |
|---|---|---|
| [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd) (MIT) | answer first, no tangents, no narration, one next step | – |
| [multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills) (no stated licence) | least code, no speculative abstraction, surgical changes | – |
| caveman | terse output style | about 45% shorter output than the baseline |
| ponytail | terse output style | about 10% lower cost in JetBrains' test |

## Decision

- Do not install any of them. Each loads about 0.6k to 2k tokens on every turn and repeats rules the global file already has.
- Instead the global rules gain three short sections, each about 200 tokens or less, replacing the lines they cover:
  - **Replies**: the first line is the answer or the next action; no tangents (a second matter becomes one question at the end); no process, reasons or caveats unless asked or unless they change what the user must do; no self-justifying lines; at most one next action or question at the end; one bad and one good Korean example. The ideas come from i-have-adhd, written in our own words.
  - **Reports**: tables by default in chat; a Mermaid diagram for flows, orders and dependencies (Paseo's chat draws it, a terminal shows the source); an HTML page only after the user agrees. A skill's own format wins, so `progress-report` stays tables only.
  - **Writing code**: the least code that does the request; reuse what the language, libraries or project have; no abstraction, option or error handling nobody needs yet; change only what the request needs, in the existing style. Written in our own words, since the karpathy-skills text has no licence. Structure stays in the `code-manager` skill.
- The rules are in English; the examples are in Korean because they show the Korean output.

## Consequences

The global file grows by about 300 tokens (about 3,700 to 4,000, estimated from characters), far less than any of the packs. Whether replies get shorter is judged by the user in use; a measured comparison like caveman's has not been run.
