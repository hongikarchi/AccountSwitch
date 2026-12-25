// Runs in Figma through use_figma and only reads: every layer of the screens named in ASK, packed small, because an answer
// holds 64 KB. figma_changes.py puts ASK in front and unpacks the answer: raw deflate in base64 between marks, with its
// length and its Adler-32, so a damaged copy is noticed.
const MOST = 62000, round = (v) => Math.round(v * 10) / 10;
const hex = (c, a) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('') + (a < 1 ? ` ${Math.round(a * 100)}%` : '');
const kind = (v) => v.toLowerCase().replaceAll('_', ' ');
const paint = (p) => p.type === 'SOLID' ? hex(p.color, p.opacity ?? 1)
  : p.type === 'IMAGE' ? `picture ${(p.imageHash || '').slice(0, 10)}`
  : p.gradientStops ? `${kind(p.type)} ${p.gradientStops.map((s) => hex(s.color, s.color.a)).join(', ')}` : kind(p.type);
const paints = (list) => list.filter((p) => p.visible !== false).map(paint).join(' + ');
const four = (a) => a.every((v) => v === a[0]) ? round(a[0]) : a.map(round).join(' ');
const unit = (v) => v.unit === 'AUTO' ? 'auto' : round(v.value) + (v.unit === 'PERCENT' ? '%' : '');
const PARTS = ['fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase'];
const letters = (s) => ({ color: paints(s.fills), font: s.fontName.family, weight: s.fontName.style, size: round(s.fontSize), line: unit(s.lineHeight),
  ...(s.letterSpacing.value && { spacing: unit(s.letterSpacing) }), ...(s.textDecoration !== 'NONE' && { decoration: kind(s.textDecoration) }),
  ...(s.textCase !== 'ORIGINAL' && { case: kind(s.textCase) }) });
function look(n) {
  const s = { type: kind(n.type) };
  if (!n.visible) s.hidden = true;
  if (n.opacity < 1) s.opacity = round(n.opacity * 100);
  if (n.rotation) s.rotation = round(n.rotation);
  if (n.type === 'TEXT') {
    const runs = n.getStyledTextSegments(PARTS).map((r) => [r.end - r.start, letters(r)]);
    Object.assign(s, runs[0] && runs[0][1]);
    if (runs.length > 1) s.runs = runs.map(([l, r]) => [l, Object.fromEntries(Object.entries(r).filter(([k, v]) => v !== s[k]))]);
    if (n.textAlignHorizontal !== 'LEFT') s.align = kind(n.textAlignHorizontal);
  } else {
    if (n.fills && paints(n.fills)) s.fill = paints(n.fills);
    if ('topLeftRadius' in n) { const r = four([n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius]); if (r) s.radius = r; }
  }
  if (n.strokes && paints(n.strokes)) {
    s.border = paints(n.strokes);
    s.borderWidth = 'strokeTopWeight' in n ? four([n.strokeTopWeight, n.strokeRightWeight, n.strokeBottomWeight, n.strokeLeftWeight]) : round(n.strokeWeight);
  }
  const effects = (n.effects || []).filter((e) => e.visible !== false).map((e) => [kind(e.type), ...(e.offset ? [round(e.offset.x), round(e.offset.y)] : []),
    round(e.radius || 0), ...(e.spread ? [round(e.spread)] : []), ...(e.color ? [hex(e.color, e.color.a)] : [])].join(' ')).join(' + ');
  if (effects) s.shadow = effects;
  if (n.layoutMode && n.layoutMode !== 'NONE') {
    s.flow = kind(n.layoutMode);
    const gap = n.layoutMode === 'GRID' ? four([n.gridRowGap, n.gridColumnGap]) : round(n.itemSpacing);
    if (gap) s.gap = gap;
    if (n.layoutMode !== 'GRID') s.place = kind(`${n.primaryAxisAlignItems} ${n.counterAxisAlignItems}`);
    const p = four([n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft]);
    if (p) s.padding = p;
  }
  // how wide and high a layer is: F fixed, H as large as what is in it, L fills its parent
  const fit = (v) => v === 'FILL' ? 'L' : v ? v[0] : 'F';
  s.fit = fit(n.layoutSizingHorizontal) + fit(n.layoutSizingVertical);
  if (n.type === 'TEXT') s.fit = n.textAutoResize === 'WIDTH_AND_HEIGHT' ? 'HH' : n.textAutoResize === 'HEIGHT' ? s.fit[0] + 'H' : s.fit;
  if (n.layoutPositioning === 'ABSOLUTE') s.free = true;
  return s;
}
// A layer is [id, name, look, x, y, width, height, what is in it]: its layers, or for a text its words. Left out are the name
// of a text, which is its words again, and the place of a layer that its parent's flow puts there.
function layer(n, flows) {
  const s = look(n), words = n.type === 'TEXT' ? n.characters : null, put = flows && !s.free;
  const row = [n.id, words === null ? n.name : 0, s, put ? 0 : round(n.x), put ? 0 : round(n.y), round(n.width), round(n.height)];
  if (words !== null) row.push(words);
  else if (n.children && n.type !== 'BOOLEAN_OPERATION') row.push(n.children.map((c) => layer(c, s.flow)));
  return row;
}
const sum = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193); return (x >>> 0).toString(36); };
const table = () => { const at = new Map(); return { list: () => [...at.keys()], of: (v) => at.get(v) ?? (at.set(v, at.size), at.size - 1) }; };
// The same with every name, look and text written once, and an id as the step from the one before it.
function small(screens) {
  const names = table(), looks = table(), texts = table();
  let own, last;
  const short = ([id, name, s, x, y, w, h, inner]) => {
    const [a, b] = id.split(':'), step = id === `${own}:${b}` ? b - last : id;
    if (step !== id) last = +b;
    return [step, name === 0 ? -1 : names.of(name), looks.of(JSON.stringify(s)), x, y, w, h, ...(inner === undefined ? [] : [typeof inner === 'string' ? texts.of(inner) : inner.map(short)])];
  };
  const rows = screens.map(([title, area, section, id, hash, l]) => { own = id.split(':')[0]; last = 0; return [title, area, section, id, hash, short(l)]; });
  return { screens: rows, names: names.list(), looks: looks.list().map((l) => JSON.parse(l)), texts: texts.list() };
}
function pack(s) {
  const b = [], out = [], head = new Map();
  for (const ch of s) {
    const u = ch.codePointAt(0);
    if (u < 128) b.push(u); else if (u < 2048) b.push(192 | u >> 6, 128 | u & 63);
    else if (u < 65536) b.push(224 | u >> 12, 128 | u >> 6 & 63, 128 | u & 63); else b.push(240 | u >> 18, 128 | u >> 12 & 63, 128 | u >> 6 & 63, 128 | u & 63);
  }
  const prev = new Int32Array(b.length);
  let hold = 0, held = 0, x = 1, y = 0;
  const bits = (v, n) => { hold |= v << held; held += n; while (held > 7) { out.push(hold & 255); hold >>>= 8; held -= 8; } };
  const code = (v, n) => { let r = 0; for (let i = 0; i < n; i++) r |= (v >> i & 1) << (n - 1 - i); bits(r, n); };
  const sign = (v) => v < 144 ? code(48 + v, 8) : v < 256 ? code(256 + v, 9) : v < 280 ? code(v - 256, 7) : code(v - 88, 8);
  const step = (v, from, k) => { for (let i = 0; ; i++) { const e = Math.max(0, (i >> k) - 1); if (v < from + (1 << e)) return [i, v - from, e]; from += 1 << e; } };
  const at = (i) => b[i] | b[i + 1] << 8 | b[i + 2] << 16;
  const seen = (i) => { if (i + 2 < b.length) { prev[i] = head.get(at(i)) ?? -1; head.set(at(i), i); } };
  for (const v of b) { x = (x + v) % 65521; y = (y + x) % 65521; }
  bits(3, 3);   // the last block, with the codes deflate has built in
  for (let i = 0; i < b.length;) {
    let best = 2, from = 0;
    if (i + 2 < b.length) for (let j = head.get(at(i)) ?? -1, tries = 24; j >= 0 && i - j <= 32768 && tries--; j = prev[j]) {
      let l = 0;
      while (l < 258 && i + l < b.length && b[j + l] === b[i + l]) l++;
      if (l > best) { best = l; from = i - j; }
    }
    if (!from) { sign(b[i]); seen(i++); continue; }
    const [c, v, e] = best === 258 ? [28, 0, 0] : step(best, 3, 2), [d, w, f] = step(from, 1, 1);
    sign(257 + c); bits(v, e); code(d, 5); bits(w, f);
    for (const end = i + best; i < end; i++) seen(i);
  }
  sign(256); bits(0, 7);
  const text = figma.base64Encode(new Uint8Array(out));
  return `FIGMA:${ASK.mark}:${text.length}:${((y * 65536) + x).toString(16)}:${text}:END`;
}
const page = await figma.getNodeByIdAsync(ASK.page);
await figma.setCurrentPageAsync(page);
const known = new Map(ASK.known), found = [], missing = [];
const inside = async (id) => { const n = await figma.getNodeByIdAsync(id); return n && !n.removed ? n : null; };
for (const [title, id, nth] of ASK.areas) {
  // without an id: a frame that was just uploaded, so the newest of that name (or the one before it, when two were)
  const area = id ? await inside(id) : page.children.filter((c) => c.type === 'FRAME' && c.name === title).sort((a, b) => b.id.split(':')[0] - a.id.split(':')[0])[nth];
  if (!area) { missing.push([title, id]); continue; }
  // the texts beside the screens are their names
  for (const section of area.children) for (const s of section.children || []) if (s.type !== 'TEXT') found.push([title, area.id, section.name, s]);
}
const met = new Set(found.map((f) => f[3].id));
for (const id of known.keys()) if (!met.has(id)) { const s = await inside(id); s ? found.push(['', '', '', s]) : missing.push(['', id]); }   // moved elsewhere, or gone
if (!ASK.from && ASK.areas[0] && !ASK.areas[0][1] && found[0]) {   // a snapshot: with pictures of its first area and of four screens in it, because an answer takes five
  const area = await inside(found[0][1]), some = found.filter((f) => f[1] === area.id).map((f) => f[3]);
  for (const n of new Set([area, ...[0, 1, 2, 3].map((k) => some[Math.round(k * (some.length - 1) / 3)])])) await n.screenshot({ scale: Math.min(1, (n === area ? 1000 : 1400) / Math.max(n.width, n.height)) });
}
const changed = [];
let same = 0;
for (let i = ASK.from; i < found.length; i++) {
  const [title, area, section, s] = found[i], l = layer(s), hash = sum(JSON.stringify([l[2], ...l.slice(5)]));   // where the screen itself stands says nothing
  if (known.get(s.id) === hash) same++; else changed.push([i, [title, area, section, s.id, hash, l]]);
}
for (let some = changed.length, answer; ; some = Math.max(1, Math.floor(some * 0.95 * MOST / answer.length))) {   // what does not fit is for another call
  answer = pack(JSON.stringify({ ...small(changed.slice(0, some).map((c) => c[1])), same, missing, next: some < changed.length ? changed[some][0] : 0 }));
  if (answer.length <= MOST || some < 2) return answer;
}
