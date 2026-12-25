// use_figma, once per page that received uploads (screens_to_figma.py): pass this file as it is, with the two values
// below set. Reads what each screen needs from the data frames on the page, so nothing of it goes through the chat.
const PAGE = '0:1';        // the page the documents were uploaded to
const FONT = '';           // a font Figma has, for texts whose own font it lacks; '' leaves them as they are
const page = await figma.getNodeByIdAsync(PAGE);
await figma.setCurrentPageAsync(page);
const NS = 'screens', out = { screens: 0, texts: 0, lines: [], lost: [], fonts: {} };
const data = {}, dataFrames = page.children.filter((n) => n.name.includes('⟦data⟧'));
for (const f of dataFrames) Object.assign(data, JSON.parse(f.findOne((n) => n.type === 'TEXT').characters));

const bare = (s) => s.replace(/[\s_-]/g, '').toLowerCase(), have = {};
for (const { fontName: f } of await figma.listAvailableFontsAsync()) (have[bare(f.family)] ??= {})[bare(f.style)] = f;
const WEIGHTS = ['thin', 'extralight', 'light', 'regular', 'medium', 'semibold', 'bold', 'extrabold', 'black'];
const fontFor = (f) => {   // the same font under the name Figma has it by, else FONT in the nearest weight
  for (const family of [f.family, f.family.replace(/ Variable$/, ''), FONT]) {
    const styles = have[bare(family)], want = WEIGHTS.indexOf(bare(f.style));
    if (!styles) continue;
    if (styles[bare(f.style)]) return styles[bare(f.style)];
    const near = WEIGHTS.filter((w) => styles[w]).sort((a, b) => Math.abs(WEIGHTS.indexOf(a) - want) - Math.abs(WEIGHTS.indexOf(b) - want))[0];
    if (want >= 0 && near) return styles[near];
  }
};
const squash = (s) => s.replace(/\s+/g, '');
const lines = (t) => (t.lineHeight.unit === 'PIXELS' ? Math.max(1, Math.round(t.height / t.lineHeight.value)) : 0);

const finishText = async (t, want) => {
  const missing = t.hasMissingFont, runs = t.getStyledTextSegments(['fontName', 'letterSpacing', 'fontSize']);
  if (t.lineHeight === figma.mixed || t.lineHeight.unit !== 'PIXELS') if (!missing) t.lineHeight = { unit: 'PIXELS', value: t.height };
  if (missing) {
    const h = t.lineHeight.unit === 'PIXELS' ? 0 : t.height;
    for (const r of runs) {
      const to = fontFor(r.fontName);
      if (!to) { out.fonts[`${r.fontName.family} ${r.fontName.style}`] = (out.fonts[`${r.fontName.family} ${r.fontName.style}`] || 0) + 1; return; }
      await figma.loadFontAsync(to);
      t.setRangeFontName(r.start, r.end, to);
    }
    if (h) t.lineHeight = { unit: 'PIXELS', value: h };
  } else for (const r of runs) await figma.loadFontAsync(r.fontName);
  if (!want) return;
  const [, count, width, clamp, , ...breaks] = want, box = t.width, wraps = count > 1 || clamp;
  if (!wraps) t.textAutoResize = 'WIDTH_AND_HEIGHT';
  if (missing && width) {   // another font draws wider or narrower: spread the difference over the letters
    t.textAutoResize = 'WIDTH_AND_HEIGHT';
    const n = [...t.characters].length, extra = (width + (clamp ? 0 : (count - 1) * t.fontSize * 0.25) - t.width) / n;
    if (!clamp && t.fontSize !== figma.mixed) for (const r of runs) t.setRangeLetterSpacing(r.start, r.end, { unit: 'PIXELS', value: (r.letterSpacing.unit === 'PIXELS' ? r.letterSpacing.value : r.letterSpacing.value * r.fontSize / 100) + extra });
  }
  if (wraps) { t.resize(box, t.height); t.textAutoResize = 'HEIGHT'; }
  if (clamp) { t.textTruncation = 'ENDING'; t.maxLines = clamp; }
  if (!clamp && lines(t) !== count && breaks.length) {   // the last means: break where the browser broke
    const at = [];
    for (let i = 0, n = 0, k = 0; i < t.characters.length && k < breaks.length; i++) {
      if (/\s/.test(t.characters[i])) continue;
      if (n++ === breaks[k]) { at.push(i); k++; }
    }
    for (const i of at.reverse()) if (t.characters[i - 1] !== '\n') { t.insertCharacters(i, '\u2028', 'BEFORE'); if (t.characters[i - 1] === ' ') t.deleteCharacters(i - 1, i); }
  }
  if (lines(t) !== count) out.lines.push([t.id, t.characters.slice(0, 24), count, lines(t)]);
};

// One layer as the parts a person changes; the same function is in read_changes.js, which compares with what is kept here.
const color = (p) => (p.type === 'SOLID' ? '#' + ['r', 'g', 'b'].map((k) => Math.round(p.color[k] * 255).toString(16).padStart(2, '0')).join('') + (p.opacity < 1 ? `/${Math.round(p.opacity * 100)}` : '') : p.type + (p.imageHash || (p.gradientStops || []).map((g) => color({ type: 'SOLID', color: g.color, opacity: g.color.a })).join('>')));
const R = (v) => Math.round(v * 10) / 10;
const paints = (list) => (list === figma.mixed ? 'mixed' : (list || []).filter((p) => p.visible !== false).map(color).join(','));
const look = (n) => {
  const auto = n.parent.layoutMode && n.parent.layoutMode !== 'NONE' && n.layoutPositioning !== 'ABSOLUTE';
  const v = { hidden: n.visible ? undefined : 1, at: auto ? undefined : `${R(n.x)},${R(n.y)}`, size: `${R(n.width)}x${R(n.height)}`, fill: paints(n.fills), stroke: paints(n.strokes) && `${paints(n.strokes)} ${n.strokeWeight === figma.mixed ? [n.strokeTopWeight, n.strokeRightWeight, n.strokeBottomWeight, n.strokeLeftWeight] : R(n.strokeWeight)}`,
    radius: n.cornerRadius === figma.mixed ? [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius].map(R).join(' ') : n.cornerRadius && R(n.cornerRadius), opacity: n.opacity < 1 ? R(n.opacity * 100) : undefined,
    shadow: (n.effects || []).filter((e) => e.visible).map((e) => `${e.type} ${e.offset ? `${R(e.offset.x)},${R(e.offset.y)} ` : ''}${R(e.radius)}${e.color ? ` ${color({ type: 'SOLID', color: e.color, opacity: e.color.a })}` : ''}`).join(';') };
  if (n.layoutMode && n.layoutMode !== 'NONE') Object.assign(v, { flow: n.layoutMode, gap: R(n.itemSpacing), padding: [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft].map(R).join(' '), align: `${n.primaryAxisAlignItems} ${n.counterAxisAlignItems}` });
  if (n.type === 'TEXT') {
    const one = (k, f) => (n[k] === figma.mixed ? n.getStyledTextSegments([k]).map((s) => f(s[k])).join('|') : f(n[k]));
    Object.assign(v, { text: n.characters, font: one('fontName', (f) => `${f.family}/${f.style}`), 'font-size': one('fontSize', R), 'line-height': one('lineHeight', (l) => (l.unit === 'AUTO' ? 'auto' : R(l.value))), 'letter-spacing': one('letterSpacing', (l) => R(l.value) + (l.unit === 'PERCENT' ? '%' : '')), 'text-align': n.textAlignHorizontal });
  }
  for (const k of Object.keys(v)) if (v[k] === undefined || v[k] === '' || v[k] === 0) delete v[k];
  return v;
};

const bySection = {};
for (const frame of [...page.children]) {
  const id = /⟦@(\w+)⟧/.exec(frame.name)?.[1], d = data[id];
  if (!d) continue;
  const todo = d.texts.map((w) => [squash(w[0]).toLowerCase(), w]), used = new Set();
  frame.name = d.name;
  frame.clipsContent = true;
  let next = 0;
  for (const n of frame.findAll(() => true)) {
    if (n.type === 'TEXT') {
      const s = squash(n.characters).toLowerCase();
      let i = todo.findIndex(([w], k) => k >= next && !used.has(k) && w === s);
      if (i < 0) i = todo.findIndex(([w], k) => !used.has(k) && w === s);
      if (i >= 0) { used.add(i); next = i + 1; }
      await finishText(n, todo[i]?.[1]);
      out.texts++;
    }
  }
  todo.forEach(([w], i) => { if (!used.has(i) && w) out.lost.push([d.name, d.texts[i][0].slice(0, 30)]); });
  const layers = {}, keys = {};
  for (const n of frame.findAll(() => true)) {
    const key = Number(/⟦(\d+)⟧/.exec(n.name)?.[1] || 0), row = d.rows[key - 1];
    if (key) keys[n.id] = key;
    if (n.type !== 'TEXT') n.name = (row?.[0] || n.name.replace(/⟦\d+⟧/, '').replace(/\s*\(\)$|\s*-\s*$/, '').trim() || 'Container') + (/:margin$/.test(n.name) && row?.[0] ? ':margin' : '');
  }
  for (const n of frame.findAll(() => true)) layers[n.id] = [keys[n.id] || 0, n.parent.id, n.parent.children.indexOf(n), n.name, look(n)];
  const kept = JSON.stringify({ id: frame.id, screen: id, name: d.name, section: d.section, hash: d.hash, rows: d.rows, frame: look(frame), layers });
  const parts = kept.match(/[\s\S]{1,30000}/g);   // an entry holds 100 kB, and a Korean letter takes three
  frame.setSharedPluginData(NS, 'parts', String(parts.length));
  parts.forEach((p, i) => frame.setSharedPluginData(NS, `p${i}`, p));
  (bySection[d.section] ??= []).push(frame);
  out.screens++;
}

// A page per section, ten screens a row.
for (const [section, frames] of Object.entries(bySection)) {
  let to = page;
  if (section) {
    to = figma.root.children.find((p) => p.name === section);
    if (!to) { to = figma.createPage(); to.name = section; }
    await to.loadAsync();
  }
  let x = 0, y = Math.max(0, ...to.children.filter((n) => !frames.includes(n)).map((n) => n.y + n.height + 160)), high = 0;
  frames.forEach((f, i) => {
    if (i && i % 10 === 0) { x = 0; y += high + 160; high = 0; }
    if (to !== page) to.appendChild(f);
    f.x = x; f.y = y; x += f.width + 80; high = Math.max(high, f.height);
  });
  (out.pages ??= []).push([to.id, to.name, frames.map((f) => f.id)]);
}
dataFrames.forEach((f) => f.remove());
return out;
