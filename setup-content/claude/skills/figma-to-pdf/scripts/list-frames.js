// List the frames of one Figma page that make the document, in page order. Read only.
// Paste into use_figma after setting PAGE_ID (and ORDER). Returns the export list and what needs a look first.
const PAGE_ID = 'SET_ME';          // the page's node id, for example '12:345'
const ORDER = 'name';              // 'name': by the leading number of the frame's name (01, 02 ... then names without
                                   // a number in canvas order); 'canvas': rows top to bottom, then left to right
const page = await figma.getNodeByIdAsync(PAGE_ID);
await figma.setCurrentPageAsync(page);
const r = v => Math.round(v * 10) / 10;
const all = page.children.filter(n => n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'SECTION');
const frames = all.filter(n => n.type !== 'SECTION');
// the document's frame size: the most common one
const count = {};
for (const f of frames) { const k = Math.round(f.width) + 'x' + Math.round(f.height); count[k] = (count[k] || 0) + 1; }
const size = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
const doc = frames.filter(f => Math.round(f.width) + 'x' + Math.round(f.height) === (size && size[0]));
const visible = doc.filter(f => f.visible);
const num = f => { const m = f.name.match(/^\s*(\d+)/); return m ? parseInt(m[1], 10) : null; };
let ordered;
if (ORDER === 'canvas') {
  const h = visible.length ? visible[0].height : 1;
  ordered = [...visible].sort((a, b) => (Math.round(a.y / (h / 2)) - Math.round(b.y / (h / 2))) || (a.x - b.x));
} else {
  const withNo = visible.filter(f => num(f) !== null).sort((a, b) => num(a) - num(b) || a.name.localeCompare(b.name));
  const rest = visible.filter(f => num(f) === null).sort((a, b) => (a.y - b.y) || (a.x - b.x));
  ordered = [...withNo, ...rest];
}
// things to settle before exporting
const sameNo = {}; for (const f of visible) { const n = num(f); if (n !== null) (sameNo[n] = sameNo[n] || []).push(f.id); }
const samePlace = [];
for (let i = 0; i < doc.length; i++) for (let j = i + 1; j < doc.length; j++)
  if (Math.abs(doc[i].x - doc[j].x) < 1 && Math.abs(doc[i].y - doc[j].y) < 1) samePlace.push([doc[i].id, doc[i].visible, doc[j].id, doc[j].visible, doc[i].name.slice(0, 30)]);
return {
  page: page.name,
  frameSize: size ? size[0] : null,
  export: ordered.map((f, i) => ({file: String(i).padStart(2, '0') + '_' + f.id.replace(':', '-') + '.pdf', id: f.id, name: f.name.slice(0, 50), x: r(f.x), y: r(f.y)})),
  hidden: doc.filter(f => !f.visible).map(f => [f.id, f.name.slice(0, 40)]),
  otherSizes: frames.filter(f => !doc.includes(f)).map(f => [f.id, f.name.slice(0, 40), Math.round(f.width) + 'x' + Math.round(f.height)]),
  sameNumber: Object.entries(sameNo).filter(e => e[1].length > 1),
  samePlace,
  looseOnCanvas: page.children.filter(n => !all.includes(n)).length,
};
