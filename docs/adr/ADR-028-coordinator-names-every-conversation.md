# ADR-028 Every conversation in the main checkout takes the coordinator's names

Status: accepted, 2026-12-13 (#166). Amends the naming table of ADR-018.

## Context

- The naming table set the coordinator's workspace title (the base branch) and tab title (`<project> 관제탑`) only at setup, and the global rules told agents to skip the main checkout when finishing names.
- Paseo names every new conversation from its first message, the main checkout included. So each new conversation there kept the first message as its tab title and a title made from it as its workspace title (user, 2026-12-13).

## Decision

| Name                           | Before        | Now                                                                                      |
| ------------------------------ | ------------- | ---------------------------------------------------------------------------------------- |
| Coordinator's workspace title  | set at setup  | set at setup and first thing in every conversation in the main checkout, when it differs |
| Coordinator tab title          | set at setup  | the same                                                                                 |
| Branch of the main checkout    | never renamed | unchanged                                                                                |
| Task workspace, tab and branch | as ADR-018    | unchanged                                                                                |

- The table in the `paseo-workflow` skill stays the one place for names; the global rules point at its coordinator rows.
- Only a project set up the Paseo way (it has `paseo.json`) is meant; a main checkout without it is set up first, which sets the same names.

## Consequences

- Names are set by an agent reading a rule, not enforced by a program, so an agent can still miss it.
- PCs get the change when AI 작업 설정 is installed again.
