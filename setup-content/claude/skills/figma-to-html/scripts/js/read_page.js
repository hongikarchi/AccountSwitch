// Figma to HTML, the preflight read (rules.md section 5). Read-only: it changes nothing in the Figma file.
// `figma_to_html.py figma-js` writes this text with the project's values in place of __CFG__; run the written file
// with use_figma and save what it returns, as it is, as JSON.
// It returns, per top-level frame that is a page, every layer with its name, type, box, visibility, opacity, fills
// (image hash, variable), text, auto layout, prototype reactions and annotations.
// A subtree that is a drawing is never walked layer by layer: a walk over thousands of vector layers runs out of
// memory, so such a subtree is counted with a cap and returned as one layer.
// use_figma returns at most about 64,000 bytes and fails above it, so the return stops at C.budget bytes and says
// where to go on (`part.next`); `figma-js --from <next>` writes the script of the next part. Every part carries a
// checksum over itself (`sum`), so a return that was changed while being saved is noticed when it is loaded.
const C = __CFG__;
const pg = figma.root.children.find(p => p.name === C.page);
if (!pg) return { error: 'no page named ' + C.page, pages: figma.root.children.map(p => p.name) };
await pg.loadAsync();
const SEP = C.sep, CAP = C.collapse, HEAVY = C.heavy, MAXL = C.maxLayers;
const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
const PREFIX = new RegExp('^[a-z][a-z0-9-]*$');
const hasRole = name => { const i = name.indexOf(SEP); return i > 0 && PREFIX.test(name.slice(0, i)); };
const roleOf = name => (hasRole(name) ? name.slice(0, name.indexOf(SEP)) : null);
const isFrame = n => n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'INSTANCE';
const VEC = new Set(['VECTOR', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR', 'BOOLEAN_OPERATION', 'RECTANGLE']);
const wantVar = new Set(), wantStyle = new Set(), wantImg = new Set(), instances = [];

const tops = [];
for (const n of pg.children) {
  if (n.type === 'SECTION') { for (const k of n.children) if (isFrame(k)) tops.push(k); }
  else if (isFrame(n)) tops.push(n);
}
const derived = n => n.name.slice(-10) === ' (derived)';
const listed = new Set(C.frames || []), only = new Set(C.only || []);
let pick = tops.filter(n => !derived(n) && (listed.has(n.name) || listed.has(n.id) || n.name.indexOf('page' + SEP) === 0));
if (!pick.length) pick = tops.filter(n => !derived(n));   // nothing named yet: read every frame, so kinds can be proposed
if (only.size) pick = tops.filter(n => only.has(n.id) || only.has(n.name));   // chosen frames, a derived copy included

function count(n, cap) {
  let c = 0; const st = [n];
  while (st.length) { const x = st.pop(); c++; if (c > cap) return c; if ('children' in x) for (const k of x.children) st.push(k); }
  return c;
}
const isImage = x => 'fills' in x && Array.isArray(x.fills) && x.fills.some(p => p.type === 'IMAGE' && p.visible !== false);
function stats(n, cap) {   // what a drawing holds, counted up to `cap` layers
  let c = 0, vec = 0, img = 0, txt = 0; const st = [n];
  while (st.length) {
    const x = st.pop(); c++; if (c > cap) break;
    if (isImage(x)) img++; else if (x.type === 'TEXT') txt++; else if (VEC.has(x.type)) vec++;
    if ('children' in x) for (const k of x.children) st.push(k);
  }
  return { n: c, vec, img, txt, over: c > cap };
}
const hasText = n => 'findAllWithCriteria' in n && n.findAllWithCriteria({ types: ['TEXT'] }).length > 0;

function paints(n, key) {
  const a = n[key];
  if (a === figma.mixed) return 'mixed';
  if (!Array.isArray(a)) return null;
  return a.filter(p => p.visible !== false).map(p => {
    const o = { t: p.type, a: r2(p.opacity === undefined ? 1 : p.opacity) };
    if (p.type === 'SOLID' && p.color) o.c = '#' + [p.color.r, p.color.g, p.color.b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    if (p.type === 'IMAGE') { o.hash = p.imageHash; o.mode = p.scaleMode; if (p.imageHash) wantImg.add(p.imageHash); }
    const al = p.boundVariables && p.boundVariables.color;
    if (al && al.id) { o.v = al.id; wantVar.add(al.id); }
    return o;
  });
}
function styleId(o, key, id) { if (typeof id === 'string' && id) { o[key] = id; wantStyle.add(id); } }

function rec(n, fx, fy, eff, hid) {
  const b = n.absoluteBoundingBox;
  const o = { id: n.id, name: n.name, type: n.type, p: n.parent.id,
    box: b ? [r1(b.x - fx), r1(b.y - fy), r1(b.width), r1(b.height)] : null };
  if (n.visible === false) o.vis = false;
  if (hid) o.hid = true;
  if (eff < 0.999) o.op = r2(eff);
  if ('fills' in n) { o.fills = paints(n, 'fills'); styleId(o, 'fs', n.fillStyleId); }
  if ('strokes' in n) { const s = paints(n, 'strokes'); if (s && s.length) { o.strokes = s; styleId(o, 'ss', n.strokeStyleId); } }
  if ('children' in n) o.kids = n.children.length;
  if ('clipsContent' in n && n.clipsContent) o.clip = true;
  if ('layoutMode' in n) {
    o.lm = n.layoutMode;
    if (n.layoutMode !== 'NONE') {
      const bv = n.boundVariables || {};
      o.gap = n.itemSpacing; o.pad = [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft];
      o.lb = ['itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'].filter(k => bv[k]);
    }
  }
  if (n.type === 'TEXT') {
    const segs = n.getStyledTextSegments(['fontName', 'fontSize']);
    const sizes = segs.map(s => s.fontSize);
    o.text = { s: n.characters.slice(0, 120), n: n.characters.length,
      fonts: [...new Set(segs.map(s => s.fontName.family))],
      missing: n.hasMissingFont ? true : undefined,   // the account lacks the font: Figma draws another, widths shift
      min: sizes.length ? Math.min(...sizes) : null, max: sizes.length ? Math.max(...sizes) : null,
      vars: Object.keys(n.boundVariables || {}) };
    if (n.textStyleId === figma.mixed) o.text.mixed = true; else styleId(o.text, 'ts', n.textStyleId);
  }
  if ('reactions' in n && n.reactions && n.reactions.length) {
    o.react = n.reactions.map(r => ({ on: r.trigger ? r.trigger.type : null,
      do: (r.actions || (r.action ? [r.action] : [])).filter(Boolean).map(a => {
        const d = { type: a.type };
        if (a.destinationId) d.to = a.destinationId;
        if (a.navigation) d.nav = a.navigation;
        if (a.url) d.url = a.url;
        return d;
      }) }));
  }
  if ('annotations' in n && n.annotations && n.annotations.length) {
    o.notes = n.annotations.map(a => a.label || a.labelMarkdown || '').filter(Boolean);
  }
  if (n.type === 'VECTOR' && b && b.height >= 2 && b.height <= 160 && b.width >= b.height * 2) {
    try { o.vp = n.vectorPaths.length; } catch (e) { /* not readable: the layer stays a plain vector */ }   // F7
  }
  if (n.type === 'INSTANCE' && !hasRole(n.name)) instances.push([o, n]);
  return o;
}

function walk(n, F, fx, fy, eff, hid) {
  for (const k of ('children' in n ? n.children : [])) {
    const h = hid || k.visible === false;
    const e = eff * ('opacity' in k ? k.opacity : 1);
    const role = roleOf(k.name);
    if (k.visible === false) F.hidden++;
    if (h && !role) { walk(k, F, fx, fy, e, h); continue; }   // inside a hidden layer only role layers are recorded (F11)
    if (F.layers.length >= MAXL) { F.truncated = true; return; }
    const o = rec(k, fx, fy, e, h);
    F.layers.push(o);
    if (role === 'drawing' || role === 'slot') { o.sub = stats(k, HEAVY); continue; }
    if ('children' in k && k.children.length) {
      if (count(k, CAP) > CAP && !hasText(k)) { o.sub = stats(k, HEAVY); o.pile = true; continue; }   // a drawing nobody named
      walk(k, F, fx, fy, e, h);
    }
  }
}

// A hash over a whole subtree (ids, names, kinds, boxes, text, pictures, links, annotations): a change to anything
// in it shows. Only with C.hashes, because it walks every layer of the page, drawings included.
const fnv = (s, x) => { x = x === undefined ? 0x811c9dc5 : x; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x; };
const sig = (n, ox, oy) => {
  const b = n.absoluteBoundingBox;
  const im = ('fills' in n && Array.isArray(n.fills)) ? n.fills.filter(p => p.type === 'IMAGE' && p.visible !== false).map(p => p.imageHash).join('+') : '';
  const re = [];
  if ('reactions' in n) for (const r of n.reactions || []) for (const a of (r.actions || (r.action ? [r.action] : []))) if (a) re.push([r.trigger ? r.trigger.type : '', a.type, a.url || a.destinationId || '', a.navigation || ''].join(','));
  const an = ('annotations' in n) ? (n.annotations || []).map(a => a.label || a.labelMarkdown || '').join('|') : '';
  return [n.id, n.name, n.type, b ? [r1(b.x - ox), r1(b.y - oy), r1(b.width), r1(b.height)].join(',') : '', n.visible === false ? 'h' : '',
    n.type === 'TEXT' ? fnv(n.characters).toString(36) : '', im, re.join(';'), an].join('~');
};
const top = n => {
  const o = { id: n.id, name: n.name, type: n.type, x: r1(n.x), y: r1(n.y), w: r1(n.width), h: r1(n.height) };
  if (C.hashes) {
    const b = n.absoluteBoundingBox, ox = b ? b.x : n.x, oy = b ? b.y : n.y;
    let c = 0, x = fnv(sig(n, ox, oy));
    if ('findAll' in n) for (const k of n.findAll(() => true)) { c++; x = fnv(sig(k, ox, oy), x); }
    o.count = c; o.hash = x.toString(36);
  }
  return o;
};
const inTops = new Set(tops.map(n => n.id));
const out = { version: 1, page: C.page, fileKey: figma.fileKey || null, separator: SEP,
  tops: tops.map(top), others: pg.children.filter(n => !inTops.has(n.id)).map(top), frames: [], sizes: {} };
for (const f of pick) {
  const fx = f.absoluteTransform[0][2], fy = f.absoluteTransform[1][2];
  const F = rec(f, fx, fy, 'opacity' in f ? f.opacity : 1, false);
  delete F.p;
  F.x = r1(f.x); F.y = r1(f.y); F.w = r1(f.width); F.h = r1(f.height); F.hidden = 0; F.layers = [];
  walk(f, F, fx, fy, 'opacity' in f ? f.opacity : 1, false);
  out.frames.push(F);
}
const vn = {}, sn = {};
for (const id of wantVar) { try { const v = await figma.variables.getVariableByIdAsync(id); vn[id] = v ? v.name : null; } catch (e) { vn[id] = null; } }
for (const id of wantStyle) { try { const s = await figma.getStyleByIdAsync(id); sn[id] = s ? s.name : null; } catch (e) { sn[id] = null; } }
const named = o => {   // ids of variables and styles become their names: the names are what code calls them (F8)
  for (const key of ['fills', 'strokes']) if (Array.isArray(o[key])) for (const p of o[key]) if (p.v) p.v = vn[p.v] || null;
  if (o.fs) o.fs = sn[o.fs] || null;
  if (o.ss) o.ss = sn[o.ss] || null;
  if (o.text && o.text.ts) o.text.ts = sn[o.text.ts] || null;
};
for (const F of out.frames) { named(F); F.layers.forEach(named); }
for (const h of wantImg) { const im = figma.getImageByHash(h); if (im) { const s = await im.getSizeAsync(); out.sizes[h] = [s.width, s.height]; } }
for (const [o, n] of instances.slice(0, 400)) {   // a component's main may carry the role for all its instances
  try {
    const m = await n.getMainComponentAsync();
    const nm = m && (m.parent && m.parent.type === 'COMPONENT_SET' ? m.parent.name : m.name);
    if (nm && hasRole(nm)) o.main = nm;
  } catch (e) { /* a missing library component: the instance keeps its own name */ }
}

// The return, cut at C.budget bytes: the first part holds the page, every frame's own entry and as many layers as fit;
// a later part holds only layers, under their frame's id. The layers are counted across the frames, in order.
const u8 = s => { let b = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b += c < 128 ? 1 : c < 2048 ? 2 : 3; } return b; };
// One spelling of a value for the checksum, the same in fth_preflight.py: numbers as whole hundredths, keys sorted.
const canon = v => v === null || v === undefined ? 'n' : typeof v === 'number' ? 'd' + Math.floor(v * 100 + 0.5)
  : typeof v === 'string' ? 's' + v.length + ':' + v : typeof v === 'boolean' ? (v ? 't' : 'f')
  : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => k + '=' + canon(v[k])).join(',') + '}';
const from = C.from || 0, all = [];
out.frames.forEach((F, i) => F.layers.forEach(o => all.push([i, o])));
const heads = out.frames.map(F => Object.assign({}, F, { layers: [] }));
const part = from === 0 ? Object.assign({}, out, { frames: heads })
  : { version: 1, page: C.page, fileKey: out.fileKey, separator: SEP, frames: [] };
let bytes = u8(JSON.stringify(part)) + 200, next = null;
const open = {};
for (let i = from; i < all.length; i++) {
  const fi = all[i][0], o = all[i][1], size = u8(JSON.stringify(o)) + 1;
  if (bytes + size > C.budget && i > from) { next = i; break; }
  if (!open[fi]) {
    open[fi] = from === 0 ? heads[fi] : { id: out.frames[fi].id, layers: [] };
    if (from !== 0) { part.frames.push(open[fi]); bytes += 60; }
  }
  bytes += size; open[fi].layers.push(o);
}
part.part = { from, next, total: all.length };
part.sum = fnv(canon(part)).toString(36);
return part;
