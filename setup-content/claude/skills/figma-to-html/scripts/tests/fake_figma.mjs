// A stand-in for Figma's plugin API, enough to run js/read_page.js without a Figma file.
//   node fake_figma.mjs <script.js> <read.json>   prints what the script returns, as JSON
// The canvas is built back from a saved read (read.json, whole): every frame and layer becomes a node that answers
// what read_page.js asks of it. What a read does not keep cannot come back: the layers inside a drawing or a pile
// are made up from its counts, and the layers a read skipped inside hidden ones are gone.
import fs from 'node:fs';

const [, , scriptPath, readPath] = process.argv;
const read = JSON.parse(fs.readFileSync(readPath, 'utf8'));
const mixed = Symbol('mixed');
const hex = c => ({ r: parseInt(c.slice(1, 3), 16) / 255, g: parseInt(c.slice(3, 5), 16) / 255, b: parseInt(c.slice(5, 7), 16) / 255 });

function paint(p) {
  const o = { type: p.t, opacity: p.a, visible: true };
  if (p.c) o.color = hex(p.c);
  if (p.t === 'IMAGE') { o.imageHash = p.hash; o.scaleMode = p.mode; }
  if (p.v) o.boundVariables = { color: { id: 'var:' + p.v } };
  return o;
}
const paints = a => (a === 'mixed' ? mixed : Array.isArray(a) ? a.map(paint) : undefined);

function node(o, ox, oy, parent, parentEff) {
  const b = o.box || [0, 0, 0, 0];
  const n = { id: o.id, name: o.name, type: o.type, parent, visible: o.vis !== false,
    x: b[0], y: b[1], width: b[2], height: b[3],
    absoluteBoundingBox: o.box ? { x: ox + b[0], y: oy + b[1], width: b[2], height: b[3] } : null };
  const eff = o.op === undefined ? parentEff : o.op;
  n.opacity = parentEff ? eff / parentEff : 1;
  n._eff = eff;
  if ('fills' in o) { n.fills = paints(o.fills); n.fillStyleId = o.fs ? 'style:' + o.fs : ''; }
  if (o.type !== 'GROUP') { n.strokes = paints(o.strokes) || []; n.strokeStyleId = o.ss ? 'style:' + o.ss : ''; }
  if (o.clip) n.clipsContent = true;
  if ('lm' in o) {
    n.layoutMode = o.lm;
    if (o.lm !== 'NONE') {
      n.itemSpacing = o.gap; [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft] = o.pad;
      n.boundVariables = Object.fromEntries((o.lb || []).map(k => [k, { id: 'var:x' }]));
    }
  }
  if (o.type === 'TEXT') {
    const t = o.text;
    n.characters = t.s + 'x'.repeat(Math.max(0, t.n - t.s.length));
    n.boundVariables = Object.fromEntries((t.vars || []).map(k => [k, { id: 'var:x' }]));
    n.textStyleId = t.mixed ? mixed : t.ts ? 'style:' + t.ts : '';
    n.hasMissingFont = !!t.missing;
    const fonts = t.fonts.length ? t.fonts : ['?'];
    const segs = fonts.map(f => ({ fontName: { family: f }, fontSize: t.min }));
    if (t.max !== t.min) segs.push({ fontName: { family: fonts[0] }, fontSize: t.max });
    n.getStyledTextSegments = () => (t.min === null ? [] : segs);
  }
  if (o.react) n.reactions = o.react.map(r => ({ trigger: r.on ? { type: r.on } : null,
    actions: r.do.map(d => ({ type: d.type, destinationId: d.to, navigation: d.nav, url: d.url })) }));
  else n.reactions = [];
  n.annotations = (o.notes || []).map(label => ({ label }));
  if (o.vp !== undefined) n.vectorPaths = Array.from({ length: o.vp }, () => ({ data: 'M 0 0 Z' }));
  if (o.type === 'INSTANCE') n.getMainComponentAsync = async () => ({ name: o.main || 'plain', parent: null });
  return n;
}

function family(n) {   // children, findAll and findAllWithCriteria for a node that may hold layers
  n.children = n.children || [];
  const all = () => { const out = []; const st = [...n.children].reverse(); while (st.length) { const x = st.pop(); out.push(x); if (x.children) st.push(...[...x.children].reverse()); } return out; };
  n.findAll = fn => all().filter(fn);
  n.findAllWithCriteria = c => all().filter(x => c.types.includes(x.type));
}

function made(o, n, ox, oy) {   // the layers of a drawing or a pile, from its counts
  const s = o.sub, total = s.over ? 100000 : s.n - 1;
  const kinds = [['VECTOR', s.vec], ['RECTANGLE', s.img], ['TEXT', s.txt]];
  let i = 0;
  for (const [type, count] of kinds) for (let k = 0; k < count && i < total; k++, i++) {
    const c = node({ id: `${o.id}-m${i}`, name: 'made', type, box: [0, 0, 1, 1], fills: type === 'RECTANGLE' ? [{ t: 'IMAGE', a: 1, hash: 'made', mode: 'FILL' }] : [],
      text: type === 'TEXT' ? { s: 'made', n: 4, fonts: ['Inter'], min: 10, max: 10 } : undefined }, ox, oy, n, n._eff);
    n.children.push(c);
  }
  for (; i < total; i++) n.children.push(node({ id: `${o.id}-m${i}`, name: 'made', type: 'VECTOR', box: [0, 0, 1, 1], fills: [] }, ox, oy, n, n._eff));
}

const CONTAINER = new Set(['FRAME', 'GROUP', 'COMPONENT', 'INSTANCE', 'BOOLEAN_OPERATION', 'SECTION']);
const page = { id: 'page:1', name: read.page, type: 'PAGE', children: [], loadAsync: async () => {} };
const byFrame = Object.fromEntries(read.frames.map(F => [F.id, F]));
for (const t of read.tops.length ? read.tops : read.frames) {
  const F = byFrame[t.id] || { id: t.id, name: t.name, type: 'FRAME', w: t.w, h: t.h, fills: [], lm: 'NONE', layers: [] };
  const ox = F.x || 0, oy = F.y || 0;
  const f = node(Object.assign({}, F, { box: [0, 0, F.w, F.h] }), ox, oy, page, 1);
  f.x = ox; f.y = oy; f.absoluteTransform = [[1, 0, ox], [0, 1, oy]];
  family(f);
  const nodes = { [F.id]: f };
  for (const o of F.layers || []) {
    const p = nodes[o.p];
    const n = node(o, ox, oy, p, p._eff);
    if (CONTAINER.has(o.type) || o.kids !== undefined) family(n);
    if (o.sub) made(o, n, ox, oy);
    p.children.push(n);
    nodes[o.id] = n;
  }
  page.children.push(f);
}
for (const o of read.others || []) page.children.push(node({ id: o.id, name: o.name, type: o.type, box: [o.x, o.y, o.w, o.h] }, 0, 0, page, 1));

const figma = {
  mixed, fileKey: read.fileKey, root: { children: [{ id: 'page:0', name: 'another page', children: [], loadAsync: async () => {} }, page] },
  variables: { getVariableByIdAsync: async id => ({ name: id.slice(4) }) },
  getStyleByIdAsync: async id => ({ name: id.slice(6) }),
  getImageByHash: h => (read.sizes && read.sizes[h] ? { getSizeAsync: async () => ({ width: read.sizes[h][0], height: read.sizes[h][1] }) } : null),
};
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const result = await new AsyncFunction('figma', fs.readFileSync(scriptPath, 'utf8'))(figma);
process.stdout.write(JSON.stringify(result));
