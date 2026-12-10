---
name: talk-to-figma
description: Talk to Figma. Turn a spoken review into placed, checkable items - take the recording's transcript together with the memos made during it (an annotated or scribbled-on PDF, sketches on a drawing, photos of marked-up prints, screenshots), tie each remark to the page and spot it is about, sort it into decision, change, question or opinion, and leave the result as notes above the pages in Figma, with the uncertain ones listed apart. Use after a critique, a design review or a meeting when the user hands over a recording or transcript with marked-up material. Triggers - 녹음본 정리, 크리틱 정리, 회의 내용 정리, 코멘트 정리해서 피그마에, 메모랑 녹음 정리, 리뷰 정리, talk to Figma.
---

# Talk to Figma

A review leaves two things: what was said, and marks on paper. Apart they are hard to use: the talk says "this part is too heavy" and only the mark shows which part. This skill joins them, place by place, and puts the result where the work is done. `<skill>` is this skill's folder.

It is not a summary of the meeting. An item that cannot be tied to a place or to a clear task is listed as such, not smoothed into a sentence.

## What the user gives

- The talk: a transcript, or notes typed during it. With audio only, use a transcription tool that is on this machine; do not send a recording to an online service without the user's word. If there is none, ask for a transcript.
- The memos: any of a PDF with comments, a flattened PDF with handwriting on it, sketches on a drawing, photos, screenshots.
- The document the memos were made on, as it was then (for a flattened PDF this lets the handwriting be found by comparison).
- The Figma file and page where the result goes, or the word that a written list is enough.
- Who spoke, when it matters whose remark decides.

Enter each file read from outside the project in the project's list of sources, if it keeps one, and copy memos into the project the turn they come.

## Order

1. **Index the memos.**
   `uv run --no-project --with pymupdf --with pillow python -X utf8 "<skill>/scripts/memo_index.py" <memo files ...> --out <work>/memo --base <the document before the review>`
   It writes an overview of every marked page and a numbered crop of every mark (`index.md`). Look at the overviews and the crops: read the handwriting, see what each sketch or circle points at. With `--base`, a box also appears where the document itself differs from the base (another version, another export); those are not marks, leave them out. Write one line per mark: page, what it marks, what it says.
2. **Cut the talk into remarks.** One remark is one thing said about one place. Keep the speaker's own words beside your short version.
3. **Tie each remark to a place**, using in this order: a page number or title said aloud; the order of the walk-through (a review usually goes page by page, so a remark sits between its neighbours); words that are on the page; a mark made at that moment. Then tie it to the mark it explains, if there is one. A mark with no remark and a remark with no place both stay in the list as they are.
4. **Sort**: decision (settled, to be followed), change (something to do), question (someone must answer), opinion (said, not decided). When a later remark overrides an earlier one, keep both and say which is later.
5. **Mark how sure the tie is**: sure, likely, unsure. Transcripts mishear names and numbers, and handwriting can be read two ways. Unsure items go into a table of their own with the crop and the quoted words, as questions to the user.
6. **Leave out** what must not go onto a page or a shared canvas: fees and contract talk, remarks about people, anything the project's rules keep internal. Say that something was left out and where it is kept, without repeating it.
7. **Show the user the table first**: page, place, the remark in short, kind, who does it, how sure. Then the unsure ones. Wait for corrections on the unsure ones; the sure ones can go on.
8. **Put it in Figma.** Fill `NOTES` in `<skill>/scripts/place_notes.js` (one note per frame, a line per item, a head line naming the review and its date) and run it with `use_figma` (load `figma:figma-use` first). The notes go above each frame, over the notes already there, in the project's colour for review notes. Without Figma, write the same table as a file where the project keeps such notes.
9. **Hand over**: the changes are then done with the `prompt-in-figma` skill, one page at a time, each note answered in place.

## Rules

- Quote, do not improve. A reviewer's sentence is kept as said next to the short version; a decision is never made stronger or softer than it was spoken.
- A remark heard once is one remark. Do not turn it into several tasks, and do not add tasks the review did not ask for.
- Facts stated in a review (an area, a level, a count) are checked against the project before they are written as facts; when they differ, say both.
- Notes are written in the language of the review, short, one item a line, in plain words.
- Notes on the canvas are for the team. Nothing from them goes onto a page that a client sees.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Guess a place to make the list look complete.
- Put fees, contract matters or remarks about people into Figma.
- Delete or rewrite notes that are already on the canvas.
- Start changing pages from this skill: it ends with the notes placed and the user's word on the unsure items.
