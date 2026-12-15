# Photo to Object: notes

Past runs and the reasons for the language. The instructions are in `SKILL.md`; nothing here is needed to do the work.

## What was run

| Run, on Rhino 8 without a window, 2026-12-14 | Result |
|---|---|
| Three made-up objects, shown alone in millimetres | every check passed |
| The same placed 15 times, ten of them one shelf, in a made-up room in metres turned against the axes | every check passed; the file as large as with three |
| `rhino-to-render`, review size, of that room | materials, colours and places arrived |
| A real object from real photographs | **no** |

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `objects.py` with `parts.py` | Python 3 | Host: a script run inside Rhino 8, with no plugin to install. Rhino makes the solids, rounds their edges and holds the blocks; `parts.py` is kept apart only so that it can be tested without Rhino |
| `make_example.py`, the tests | Python 3 | Tools of the same part |
