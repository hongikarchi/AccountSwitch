---
name: code-to-kakao
description: Code to Kakao. Turns what changed in a git repository (a commit range, the commits since a ref, or the last few commits) into a short Korean KakaoTalk note for people who do not read code, saves it, copies it to the clipboard and shows it. scripts/changes.py reads the history as JSON and copies a text file to the clipboard; it never merges, pushes or opens a pull request. Use when the user asks for 카톡 메모, 카카오톡 노트, 변경 내용 공유, 이번에 뭐 바뀌었는지 정리, push 메모, or a note of what a push or a set of commits changed.
---

# Code to Kakao

A short note in Korean that tells people outside the code what changed. The script collects facts; the note is written by hand from them.

Run the script (from inside the repository, or with `--repo <path>`):

```
uv run --no-project python -X utf8 "<skill dir>/scripts/changes.py" last 5
uv run --no-project python -X utf8 "<skill dir>/scripts/changes.py" since <ref>
uv run --no-project python -X utf8 "<skill dir>/scripts/changes.py" range <from> <to>
uv run --no-project python -X utf8 "<skill dir>/scripts/changes.py" clip <file>
```

## Steps

1. **Range.** Take the range the user names. If none is named, use what the project's CLAUDE.md says (for example the last merge to the main branch), or ask once.
2. **Facts.** Run `changes.py` for that range. It prints `from`, `to`, `commits` (hash, date, subject, body), `files` (status, path, lines added and deleted) and `shortstat`. Where a subject does not say what changed for the reader, read the diff: `git diff <from>..<to> -- <file>`.
3. **Project words.** The title's bracket text (such as `[<project> push]`) and what counts as a subject for this project's readers (pages, drawings, models, data, numbers) come from the project's CLAUDE.md. If it does not say, ask once and suggest adding it there.
4. **Write the note** in Korean, in this form:

   ```
   [<project> push] MM/DD HH:MM

   1. <subject of a group of changes, in the readers' terms>
   1.1 <one fact>
   1.2 <one fact>

   2. <next subject>
   2.1 <one fact>
   ```

   - An empty line after the title and between numbered groups.
   - 2 to 5 numbered subjects. Group commits by meaning, not one line per commit. Details as 1.1, 1.2, one fact a line, short.
   - Numbers as before → after where a value changed (면적 1,200 → 1,350 m²).
   - Every line ends in a noun: 페이지 추가, 값 변경, 도면 교체. Never ~요, ~습니다, ~함 or ~음.
   - No first person (우리, 저희): name the item itself.
   - No commit count, no compare link, no hashes.
   - Name a file only when it helps the reader find it.
   - Plain words for state: 배포 안 함, not internal shorthand.
   - No emoji, no exclamation marks, no hype words (강력한, 완벽하게, 혁신적인), no em dashes.
   - No personifying code, data or tools (코드가 ~한다, 데이터가 살아남).
   - Nothing about internal folders, server paths, fees, contracts or internal documents.
5. **Save.** Write the note as a UTF-8 `.txt` where the project keeps such notes (its CLAUDE.md says where; otherwise ask once). Name it by time, `YYMMDD_HHMM.txt`. Keep notes out of git unless the project says otherwise.
6. **Copy and show.** Run `changes.py clip <that file>` and show the note in the reply as a code block, so it can be pasted into KakaoTalk as it is.

## Notes

- Windows: the clipboard is set through PowerShell `Set-Clipboard`, reading the file as UTF-8. macOS: `pbcopy`.
- Bash heredocs break on Korean text: write the note with the file-writing tool, not with `echo` or a heredoc.
- The script is read only. Pushing, merging and opening pull requests belong to the project's own tools.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.
