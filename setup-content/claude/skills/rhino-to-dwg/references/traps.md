# Traps

Found on the first set an office accepted, in five rounds. Each rule is kept by the scripts; the list says why, so that nobody simplifies it away.

| What went wrong                                                                      | The rule                                                                                                                                            |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| One DWG a sheet at the sheet's scale, words as outlines                              | X files at real size in model space, drawings side by side, words as text                                                                           |
| Almost everything on one layer, copied from a simplified modelling file              | Start from the office's standard DWG and CTB, never from some project's drawing; no invented layers                                                 |
| Walls as thin as the neighbours                                                      | An element lies on the layer the office's own drawings use for it, and the CTB gives the weight. Plot ours and theirs at the same scale and compare |
| Furniture and doors as loose lines, leaders as a line and a hatch, titles off centre | Blocks, one definition a type; LEADER objects (not MLEADER); dimension objects; marks as blocks whose every word is an attribute                    |
| No frame, no references                                                              | One main file with the frames, X files without, attached with paths beside the main file                                                            |
| Letters of the frame's labels lost, its address garbled                              | The frame block stays the office's to the last value, and the file carries the office's code page                                                   |

## ACadSharp, the DWG library

- It drops a hatch's island style (writes Normal) and adds a seed point at 0,0: `to_dwg` puts both back from the drawing.
- It writes a Western code page, or the Korean one under an old number. `to_dwg` copies the two bytes at 0x13 of the header from the office's file; 40 is ANSI_949.
- Its DXF reader leaves a block's attributes loose behind the block and reads a leader without its arrow: `to_dwg` mends both.
- ezdxf reads and writes DXF only, so each file is drawn as DXF, written as DWG, and read back as DXF for the checks.

## Text

A CAD program draws justified text from its starting point until someone edits it. The alignment point alone is not enough: the starting point is worked out from the font's own widths. A text style may name a font file Windows keeps inside a collection (`Dotum.ttf` is a face of `gulim.ttc`), so the font is found by its family too.

## In the CAD program

- ZWCAD shows attached references faded (`XDWGFADECTL`). That is a setting of the program, not a fault of the file.
- A dynamic block of the office's loses its dynamic behaviour on the way; its look and attributes stay.
- Where an office block's tags are not in `cad.json`, its attributes are filled in the order the block defines them.
