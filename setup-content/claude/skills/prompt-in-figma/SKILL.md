---
name: prompt-in-figma
description: Prompt in Figma. Work from the notes people leave on a Figma canvas - read the text notes lying above each page, list them back, do them one page at a time, check each result by picture, and answer each note in place (the person's text struck, a line saying what was done added under it). Use when the user says the requests are written in Figma, asks to process the notes, comments or red marks on a page, or points at a page and says to do what is written there. Triggers - 주석 처리해줘, 빨간 주석, 피그마에 적어놨어, 피그마 메모 반영, 코멘트 처리, 주석 읽어봐, prompt in Figma.
---

# Prompt in Figma

People write what they want next to the page it is about; this skill turns those notes into work and leaves the answer where the request was. `<skill>` is this skill's folder. Load the `figma:figma-use` skill before any `use_figma` call.

A note is a text layer lying loose on the canvas, above the frame it is about. It is not a Figma comment (the pin kind); when the user means comments, read them with `get_comments` and follow the same order.

## What the project provides

- The Figma file and page.
- What the note colours mean (for example red: a request from the user, green: scale notes, black: a director's review). Read the project's CLAUDE.md; when it does not say, show the colour counts from step 1 and ask once, then write the answer into the project's notes so it is not asked again.
- The project's own design rules (sizes, type, spacing). A note is carried out inside those rules; where a note goes against one, say so before doing it.

## Order

1. **Read.** Set `PAGE_ID` in `<skill>/scripts/read_notes.js` and run it. Once the colours' meanings are known, put the request colours into `ONLY_COLOURS` so that captions and other people's notes are not listed as work. It returns, per frame, the notes that still ask for something (`open`), emptied note slots, marks drawn by hand on a page (`marks`), and notes that belong to no frame.
2. **List back** to the user in their language, one row per note: page, what it asks in your own short words, what you will do, anything unclear. Ask about the unclear ones in the same message and start on the clear ones. A note that needs facts the project does not hold, or that conflicts with an earlier decision of the user's, goes back as a question, not as work.
3. **One page at a time.** For each page:
   1. Read the nodes you will change again, right before changing them. Other people edit the file at the same time: ids, places and whole frames change.
   2. Do only what the note says. Do not tidy, restyle or "also fix" anything else on the page; propose such things in a line.
   3. Check by picture: `get_screenshot` of the frame, and for small type or thin lines a magnified copy (`<skill>/scripts/zoom_check.js`: `make`, picture, `remove`). A script's return saying "done" is not a check.
   4. Answer the note with `<skill>/scripts/answer_note.js` (`NOTE_ID`, `ANSWER`): one or two short lines saying what was done, in the note's language. When only a part was done, say which part and why the rest was not.
   5. Record the change where the project records Figma changes, if it has such a log.
4. **Report**: per page what changed and what the user must look at or decide. Notes left unanswered are named with the reason.

## Rules that came from use

- The person's notes, marks and sketches are theirs. They are never deleted, moved or restyled. A mark drawn on a page (a red outline, an arrow) stays until its owner removes it; say when one must go before printing.
- A mark is a pointer: "up to here", "this part". Read the mark's place together with the note's words. When asked to draw something a person sketched, add it on top and leave their lines.
- Layers we made and replaced are deleted, not hidden.
- Many pages in one go only when the user asks for that in those words. Otherwise a mistake on one page is found before it is on thirty.
- A heavy page (a plan with thousands of vectors): read direct children, change one such page per call, and make bulk changes in time slices that can be run again. A call that passes Figma's time limit keeps nothing; a call the user stopped midway may have written a part, so read the state before going on.
- Take times from the clock, not from memory, when a log wants a time.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Answer a note before its result was checked by picture.
- Strike or rewrite a note without doing it, or remove a note to make the canvas tidy.
- Guess at an ambiguous note on a page that goes to a client. Ask.
- Leave `_check_zoom` copies on the canvas.
