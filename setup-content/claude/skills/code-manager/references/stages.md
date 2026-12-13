# Stages

How app-level work runs: a product people use (one with `docs/PRD.md`) is built in five stages, like Kiro's requirements, design and tasks, mapped onto the documents of `documents.md`. A stage starts when the one before it has passed its check. A library, a pipeline or an analysis keeps the document rules without the stages.

## The five stages

| Stage | Writes | Passes when |
|---|---|---|
| 1. Promise | `docs/PRD.md`. Under Success, one item per feature the product promises, as "Success when …", checkable by a number, a time or a yes or no | every feature has its item, and the PRD test of `documents.md` holds for each |
| 2. Behaviour | `docs/SPEC.md`: how each promised feature behaves | each Success item is served by a SPEC section |
| 3. Order | `docs/PLAN.md` milestones (`Milestone`, `Verified by`) and the issues; each issue names the SPEC section it serves | every SPEC section has a milestone and an issue |
| 4. Screens | the screen plan, wireframes, mockups, the front in code (below) | **the user confirms the front** |
| 5. Features | the back end and the wiring: the sample data is replaced by the real parts | each milestone's "Verified by" holds |

- **Stage 1 stays promise.** An item says what a person gets, not how a screen shows it: "Success when a person finds last week's notes in under 10 seconds" passes; "Success when the search box lists …" is SPEC.
- **Stage 4, in order.**
  1. Screen plan: the list of screens and the flow between them go into SPEC, the components each screen is made of into DESIGN. No separate screens document.
  2. Wireframes in Figma: one frame per screen, grey boxes and real labels, no look.
  3. Mockups: the real look from the design system, the page structure, and prototype links between the frames so the user clicks through.
  4. The front in code: the screens built in the project's tree with sample data and no back end.
     The way between Figma and code is the Figma skills', not this page's: `figma-to-html` (frames into code), `html-to-figma` (built screens onto the canvas), `link-figma-and-html` (while both sides are edited).
- **The look comes from the design system** (SKILL.md, "never invents a look"). Wireframes have no look and may be drawn while `docs/DESIGN.md` says `Design system: not set`; mockups and the coded front wait for it. A missing design system is a frame question (below): ask it at stage 1, so that the work does not stop at stage 4.
- **Stage 5 waits for the user's yes on the front.** No back end before it. The back end's parts and languages follow `languages.md` and `structure.md`; how Claude controls the program, `ai-access.md`.
- **Going back.** A finding, at any stage, is fixed in the earliest document it touches first (PRD, then SPEC, then PLAN), and the stages after it are brought up to date in order.

## Two ways to run them

| | AI self-review (default) | User gate per stage |
|---|---|---|
| After each stage | a reviewer agent that did not write the stage checks it; the writer fixes what it finds; the work moves on | the user gets a plain summary in their language, and the next stage starts only after their yes |
| The user looks | at stage 4: the Figma mockups with their links, and the front | after every stage |
| For | work that runs while the user is away | when the user has time and asks for it |

- **The reviewer** gets this page, `documents.md`, the stage's documents and the ones it serves (stage 3 is checked against SPEC and PRD), and the stage's "Passes when". It never gets the writer's summary or conclusions.
- **Questions for the user** become issues, each with a recommendation, and the work goes on with the recommendation. Only a question that changes the frame stops the stage it touches until the user answers: who the product is for, why it exists, what success is, what is out of scope, and whether a design system is set.
- **Where it is recorded.** Which way a project runs is a rule of its working notes. Each stage's review, its answers and the user's yes live in its issue or pull request, never in a file (`documents.md`, "No status in files").
