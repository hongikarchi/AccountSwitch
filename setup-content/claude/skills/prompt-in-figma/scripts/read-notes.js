// Read the notes people left on a Figma canvas, page by page. Read only.
// A note is a text layer lying loose on the canvas (not inside a frame); it belongs to the frame under it.
// Paste into use_figma after setting PAGE_ID. Keep the return: it is the work list.
const PAGE_ID = 'SET_ME';
const ONLY_FRAMES = [];            // frame ids to read; empty reads every frame
const ONLY_COLOURS = [];           // note colours that are requests, for example ['#ff2d55']; empty lists every colour
const page = await figma.getNodeByIdAsync(PAGE_ID);
await figma.setCurrentPageAsync(page);
const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const frames = page.children.filter(n => (n.type === 'FRAME' || n.type === 'COMPONENT') && n.visible && (!ONLY_FRAMES.length || ONLY_FRAMES.includes(n.id)));
const loose = page.children.filter(n => n.type === 'TEXT' && n.visible);
const owner = t => {                                   // the nearest frame under the note, in its column
  const cx = t.x + Math.min(t.width, 200) / 2;
  const under = frames.filter(f => cx >= f.x - 20 && cx <= f.x + f.width + 20 && f.y >= t.y);
  under.sort((a, b) => a.y - b.y);
  return under[0] || null;
};
const byFrame = {}; const colours = {}; const noFrame = [];
for (const t of loose) {
  const text = t.characters;
  const f = owner(t);
  const paint = t.fills !== figma.mixed && t.fills[0];
  const colour = paint && paint.type === 'SOLID' ? hex(paint.color) : 'mixed';
  const segs = t.getStyledTextSegments(['textDecoration']);
  const openText = segs.filter(s => s.textDecoration !== 'STRIKETHROUGH').map(s => s.characters).join('');
  const openLines = openText.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('->'));
  const note = {id: t.id, name: t.name, colour, y: Math.round(t.y), empty: !text.trim(),
                open: openLines.join(' / ').slice(0, 600),          // what still asks for something
                answered: text.includes('->'), all: text.length > 600 ? text.slice(0, 600) + ' ...' : text};
  if (text.trim()) colours[colour] = (colours[colour] || 0) + 1;
  if (ONLY_COLOURS.length && !ONLY_COLOURS.includes(colour)) continue;
  if (!f) { if (text.trim()) noFrame.push(note); continue; }
  (byFrame[f.id] = byFrame[f.id] || {frame: f.name.slice(0, 50), notes: []}).notes.push(note);
}
// marks drawn on a page by hand: loose shapes lying over a frame, and direct children of a frame stroked in a pure red
const marks = [];
for (const f of frames) {
  for (const n of page.children) {
    if (n === f || n.type === 'TEXT' || frames.includes(n) || !n.visible) continue;
    if (n.x < f.x + f.width && n.x + n.width > f.x && n.y < f.y + f.height && n.y + n.height > f.y) marks.push({frame: f.name.slice(0, 30), id: n.id, name: n.name, type: n.type, where: 'on the canvas over the frame'});
  }
  for (const n of f.children) {
    if (!n.visible || !('strokes' in n)) continue;
    if (n.strokes.some(p => p.type === 'SOLID' && p.visible !== false && p.color.r > 0.9 && p.color.g < 0.35 && p.color.b < 0.45))
      marks.push({frame: f.name.slice(0, 30), id: n.id, name: n.name, type: n.type, where: 'inside the frame', x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.width), h: Math.round(n.height)});
  }
}
const list = Object.entries(byFrame).map(([id, v]) => ({frameId: id, frame: v.frame, notes: v.notes.sort((a, b) => a.y - b.y)}))
  .sort((a, b) => a.frame.localeCompare(b.frame));
return {
  page: page.name,
  colours,                                             // how many notes of each colour: ask once what each colour means
  open: list.map(v => ({...v, notes: v.notes.filter(n => n.open)})).filter(v => v.notes.length),
  emptySlots: list.flatMap(v => v.notes.filter(n => n.empty).map(n => [v.frame, n.id, n.colour])),
  answeredOnly: list.flatMap(v => v.notes.filter(n => !n.empty && !n.open).map(n => [v.frame, n.id])).length,
  marks, noFrame,
};
