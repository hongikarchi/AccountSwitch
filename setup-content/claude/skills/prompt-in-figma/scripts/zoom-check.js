// A magnified copy of one part of a frame, to check small type and thin lines by picture: get_screenshot does not
// enlarge a node beyond its own size. Run once with MODE 'make', take the picture of the returned id with
// get_screenshot, then run again with MODE 'remove'. The copy lies far off the canvas and is always removed.
const PAGE_ID = 'SET_ME';
const MODE = 'make';               // 'make' or 'remove'
const FRAME_ID = 'SET_ME';
const REGION = [0, 0, 300, 200];   // x, y, width, height inside the frame, in its own units
const SCALE = 4;
const page = await figma.getNodeByIdAsync(PAGE_ID);
await figma.setCurrentPageAsync(page);
if (MODE === 'remove') {
  let n = 0; for (const c of [...page.children]) if (c.name === '_check_zoom') { c.remove(); n++; }
  return {removed: n};
}
const f = await figma.getNodeByIdAsync(FRAME_ID);
const [ox, oy, w, h] = REGION;
const far = Math.min(...page.children.map(c => c.x)) - 6000;
const t = figma.createFrame(); t.name = '_check_zoom'; t.resize(w, h); t.x = far; t.y = 0; t.clipsContent = true;
const solid = f.fills !== figma.mixed ? f.fills.filter(p => p.type === 'SOLID') : [];
t.fills = solid.length ? JSON.parse(JSON.stringify(solid)) : [{type: 'SOLID', color: {r: 1, g: 1, b: 1}}];
const loaded = new Set();
const fonts = async n => {
  if (n.type === 'TEXT') for (const s of n.getStyledTextSegments(['fontName'])) { const k = s.fontName.family + '/' + s.fontName.style; if (!loaded.has(k)) { await figma.loadFontAsync(s.fontName); loaded.add(k); } }
  else if ('children' in n && n.children.length < 400) for (const c of n.children) await fonts(c);
};
let copied = 0;
for (const c of f.children) {
  if (!c.visible) continue;
  if (c.x + c.width < ox || c.x > ox + w || c.y + c.height < oy || c.y > oy + h) continue;
  await fonts(c);
  const k = c.clone(); t.appendChild(k); k.x = c.x - ox; k.y = c.y - oy; copied++;
}
t.rescale(SCALE);
return {id: t.id, copied, size: [t.width, t.height]};
