// Put the items of a review above the pages they are about, as text notes on the canvas.
// One note per frame, its lines the items for that page. Paste into use_figma after setting the values.
// Run again with the same TAG and it changes nothing where a note with the same text is already there.
const PAGE_ID = 'SET_ME';
const TAG = 'talk_note_YYMMDD';    // the layer name of every note of this review: one tag per review
const COLOUR = '#000000';          // the colour the project uses for review notes
const HEAD = '';                   // first line of each note, for example '[review 12/04 morning]'; may be empty
const NOTES = [
  // {frame: '12:345', lines: ['- move the title up', '- which line is the ground? label it']},
];
const page = await figma.getNodeByIdAsync(PAGE_ID);
await figma.setCurrentPageAsync(page);
const rgb = h => ({r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255});
// the type of the notes already on the canvas, so the new ones sit with them; otherwise a bold face that has the script
const loose = page.children.filter(n => n.type === 'TEXT' && n.visible && n.fontName !== figma.mixed && n.fontSize !== figma.mixed);
let font = null, size = null;
if (loose.length) { font = loose[0].fontName; size = loose[0].fontSize; }
else {
  const have = await figma.listAvailableFontsAsync();
  for (const fam of ['Noto Sans KR', 'Pretendard', 'Inter']) {
    const f = have.find(x => x.fontName.family === fam && x.fontName.style === 'Bold');
    if (f) { font = f.fontName; break; }
  }
}
if (!font) return {error: 'no font found for the notes'};
await figma.loadFontAsync(font);
const made = [], kept = [], missing = [];
for (const N of NOTES) {
  const f = await figma.getNodeByIdAsync(N.frame);
  if (!f || f.parent !== page) { missing.push(N.frame); continue; }
  const text = (HEAD ? HEAD + '\n' : '') + N.lines.join('\n');
  const column = page.children.filter(n => n.type === 'TEXT' && n.x < f.x + f.width && n.x + n.width > f.x && n.y < f.y && n.y > f.y - 4000);
  if (column.some(n => n.name === TAG && n.characters === text)) { kept.push(N.frame); continue; }
  const top = column.length ? Math.min(...column.map(n => n.y)) : f.y;
  const t = figma.createText();
  page.appendChild(t);
  t.name = TAG; t.fontName = font; t.fontSize = size || Math.round(f.width / 42 * 10) / 10;
  t.fills = [{type: 'SOLID', color: rgb(COLOUR)}];
  t.characters = text;
  t.resize(f.width, t.height); t.textAutoResize = 'HEIGHT';
  const gap = Math.round(t.fontSize * 0.5);
  t.x = f.x; t.y = top - gap - t.height;
  made.push({frame: f.name.slice(0, 30), id: t.id, y: Math.round(t.y), h: Math.round(t.height)});
}
return {made, kept, missing};
