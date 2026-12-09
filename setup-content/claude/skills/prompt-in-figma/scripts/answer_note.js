// Answer a note on the canvas after its work is done and checked: the person's text is struck, never removed, and a
// line "-> what was done" is added. A note the person had emptied gets the answer written into it.
// Paste into use_figma after setting the three values.
const PAGE_ID = 'SET_ME';
const NOTE_ID = 'SET_ME';
const ANSWER = 'SET_ME';           // one or two short lines in the note's language, without the leading "->"
const page = await figma.getNodeByIdAsync(PAGE_ID);
await figma.setCurrentPageAsync(page);
const t = await figma.getNodeByIdAsync(NOTE_ID);
if (!t || t.type !== 'TEXT' || t.parent !== page) return {error: 'not a loose text note on this page', id: NOTE_ID};
const segs = t.getStyledTextSegments(['fontName']);
for (const s of segs) await figma.loadFontAsync(s.fontName);
if (!segs.length && t.fontName !== figma.mixed) await figma.loadFontAsync(t.fontName);
const before = {y: t.y, h: t.height, text: t.characters};
const line = '-> ' + ANSWER.trim();
if (before.text.includes(line)) return {note: 'already answered with this line', id: t.id};
if (!before.text.trim()) {
  t.characters = line;
} else {
  // strike what is not struck yet and is not an earlier answer
  let pos = 0;
  for (const l of before.text.split('\n')) {
    if (l.trim() && !l.trim().startsWith('->')) t.setRangeTextDecoration(pos, pos + l.length, 'STRIKETHROUGH');
    pos += l.length + 1;
  }
  const at = t.characters.length;
  t.insertCharacters(at, '\n' + line);
  t.setRangeTextDecoration(at, t.characters.length, 'NONE');
}
if (t.textAutoResize === 'NONE' || t.textAutoResize === 'TRUNCATE') t.textAutoResize = 'HEIGHT';
// the note grows upward so its bottom stays where it was; notes above it in the same column move up by as much
const grow = t.height - before.h;
if (grow > 0.5) {
  t.y = before.y - grow;
  const above = page.children.filter(n => n !== t && n.type === 'TEXT' && n.x < t.x + t.width && n.x + n.width > t.x
    && n.y + n.height <= before.y + 1 && n.y + n.height > before.y - 1500);
  for (const n of above) n.y -= grow;
}
const hit = page.children.filter(n => n !== t && n.x < t.x + t.width && n.x + n.width > t.x && n.y < t.y + t.height && n.y + n.height > t.y).map(n => [n.id, n.name]);
return {id: t.id, y: t.y, h: t.height, grew: Math.round(grow), overlaps: hit, text: t.characters};
