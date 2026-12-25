// use_figma, once after `send` (`screens_to_figma.py finish-js` prints it with PAGE, FONT and screen_layers.js in
// front). What each screen needs is in the data frames on the page, so none of it goes through the chat, and nothing
// has to be read afterwards: names, text lines, places and the snapshot are done here, and only what needs a person's
// eye is returned.
const began = Date.now(), page = await figma.getNodeByIdAsync(PAGE);
await figma.setCurrentPageAsync(page);
const out = { screens: 0, texts: 0, sameLines: 0, spaced: 0, joined: [], broken: [], otherLines: [], lost: [], noFont: {}, otherFont: {}, replaced: 0, leftAsChanged: [] };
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
    const near = WEIGHTS.filter((w) => styles[w]).sort((a, b) => Math.abs(WEIGHTS.indexOf(a) - want) - Math.abs(WEIGHTS.indexOf(b) - want) || WEIGHTS.indexOf(b) - WEIGHTS.indexOf(a))[0];
    if (want >= 0 && near) return styles[near];
  }
};
const squash = (s) => s.replace(/\s+/g, '').toLowerCase();
const linesOf = (t) => Math.max(1, Math.round(t.height / t.lineHeight.value));

// Where Figma ends the lines: the characters before each end that are not spaces, read from an SVG of the text.
let last = [];
const breaksOf = async (t) => {
  const svg = await t.exportAsync({ format: 'SVG_STRING', svgOutlineText: false }), rows = {};
  for (const [, y, words] of svg.matchAll(/<tspan[^>]* y="([\d.-]+)"[^>]*>([^<]*)</g))
    rows[y] = (rows[y] || 0) + words.replace(/&(#?)(x?)(\w+);/g, (_, code, hex, c) => { const n = code ? parseInt(c, hex ? 16 : 10) : 65; return [10, 32, 160, 0x2028, 0x2060].includes(n) ? '' : n > 0xffff ? 'xx' : 'x'; }).replace(/\s/g, '').length;
  let n = 0;
  return last = Object.keys(rows).sort((a, b) => a - b).map((y) => n += rows[y]).slice(0, -1);
};
const placeOf = (words, n) => { for (let i = 0; i < words.length; i++) if (!/[\s\u2060]/.test(words[i]) && n-- === 0) return i; };

const finishText = async (t, want, where) => {
  const runs = t.getStyledTextSegments(['fontName', 'letterSpacing', 'fontSize', 'lineHeight']), before = t.height;
  const fonts = [];
  let other = false;
  for (const r of runs) {
    const to = t.hasMissingFont ? fontFor(r.fontName) : r.fontName;
    if (!to) { const k = `${r.fontName.family} ${r.fontName.style}`; out.noFont[k] = (out.noFont[k] || 0) + 1; return; }
    await figma.loadFontAsync(to);
    fonts.push(to);
    if (bare(to.family) !== bare(r.fontName.family.replace(/ Variable$/, '')) && bare(to.family) !== bare(r.fontName.family)) { other = true; const k = `${r.fontName.family} ${r.fontName.style} > ${to.family} ${to.style}`; out.otherFont[k] = (out.otherFont[k] || 0) + 1; }
  }
  // Figma writes no part of a text while another part has a missing font, so the whole text gets the first font and the parts follow.
  if (t.hasMissingFont) {
    t.fontName = fonts[0];
    runs.forEach((r, i) => { if (i) t.setRangeFontName(r.start, r.end, fonts[i]); });
  }
  const px = runs.filter((r) => r.lineHeight.unit === 'PIXELS').map((r) => r.lineHeight.value);
  if (!want) return;
  const [, count, width, widest, clamp, , ...breaks] = want, own = t.characters.split('\n').length;   // `own`: lines the text itself has
  const box = t.width, sizing = t.layoutSizingHorizontal, wraps = count > own || clamp > 0;
  t.lineHeight = { unit: 'PIXELS', value: px.length ? Math.max(...px) : before / count };
  const settle = () => {
    t.textAutoResize = wraps ? 'HEIGHT' : 'WIDTH_AND_HEIGHT';
    if (wraps && Math.abs(t.width - box) > 0.1) t.resize(box, t.height);
    if (wraps && sizing === 'FILL') t.layoutSizingHorizontal = 'FILL';
  };
  const space = (more) => {
    for (const r of t.getStyledTextSegments(['letterSpacing', 'fontSize'])) t.setRangeLetterSpacing(r.start, r.end, { unit: 'PIXELS', value: (r.letterSpacing.unit === 'PIXELS' ? r.letterSpacing.value : r.letterSpacing.value * r.fontSize / 100) + more });
  };
  settle();
  if (clamp) { t.textTruncation = 'ENDING'; t.maxLines = clamp; }
  if (!clamp && width && !(wraps && own > 1) && (other || linesOf(t) !== count)) {   // spread the difference in width over the letters
    t.textAutoResize = 'WIDTH_AND_HEIGHT';
    const natural = wraps ? width + (count - 1) * Math.max(...runs.map((r) => r.fontSize)) * 0.25 : widest;
    space((natural - t.width) / Math.max(...t.characters.split('\n').map((l) => l.length)));
    settle();
    out.spaced++;
  }
  if (wraps && breaks.length) {
    const sure = clamp ? breaks.slice(0, clamp - 1) : breaks, title = [where, t.characters.slice(0, 30)], tried = {};
    for (let turn = 0; turn < 12 + 2 * sure.length; turn++) {
      const got = await breaksOf(t), k = sure.findIndex((n, i) => got[i] !== n);
      if (k < 0 && (clamp || got.length === sure.length)) break;
      if (k < 0 || got[k] < sure[k]) { space(-0.005 * Math.max(...runs.map((r) => r.fontSize))); settle(); continue; }   // a line too wide for the box
      const at = placeOf(t.characters, sure[k]), end = at + /^\S*/.exec(t.characters.slice(at))[0].length;
      if (tried[k]) {   // the last means: break where the browser broke
        t.insertCharacters(at, '\u2028', 'BEFORE');
        if (!out.broken.includes(title)) out.broken.push(title);
        if (tried[k]++ > 1) break;
      } else {   // Figma ends a line inside a Korean word, `word-break: keep-all` does not: an unseen joiner keeps the word whole
        for (let i = end - 1; i > at; i--) t.insertCharacters(i, '\u2060', 'BEFORE');
        if (!out.joined.includes(title)) out.joined.push(title);
        tried[k] = 1;
      }
    }
    if (sure.some((n, i) => n !== last[i]) || (!clamp && last.length !== sure.length)) { out.otherLines.push([...title, count, last.length + 1]); return; }
  }
  if (linesOf(t) === count) out.sameLines++; else out.otherLines.push([where, t.characters.slice(0, 30), count, linesOf(t)]);
};

const placed = [], idOf = (frame) => /⟦@(\w+)⟧/.exec(frame.name)?.[1];
for (const frame of page.children.filter((f) => data[idOf(f)]).sort((a, b) => data[idOf(a)].order - data[idOf(b)].order)) {   // documents arrive in any order
  const id = idOf(frame), d = data[id];
  const todo = d.texts.map((w) => squash(w[0])), used = new Set(), keys = {}, all = frame.findAll(() => true);
  let next = 0;
  for (const n of all.filter((l) => l.type === 'TEXT')) {
    const s = squash(n.characters);
    let i = todo.findIndex((w, k) => k >= next && !used.has(k) && w === s);
    if (i < 0) i = todo.findIndex((w, k) => !used.has(k) && w === s);
    if (i >= 0) { used.add(i); next = i + 1; }
    await finishText(n, d.texts[i], d.name);
    out.texts++;
  }
  todo.forEach((w, i) => { if (!used.has(i) && w) out.lost.push([d.name, d.texts[i][0].slice(0, 30)]); });
  for (const n of all) {   // names last: a run that stopped half way can be started again
    const key = Number(/⟦(\d+)⟧/.exec(n.name)?.[1] || 0), row = d.rows[key - 1];
    if (key) keys[n.id] = key;
    if (n.type !== 'TEXT') n.name = row?.[0] ? row[0] + (/:margin$/.test(n.name) ? ':margin' : '') : n.name.replace(/⟦\d+⟧/, '').replace(/\s*\(\)|\s*-\s*$/g, '').trim() || 'Container';
  }
  frame.name = d.name;
  frame.clipsContent = true;
  placed.push([frame, d]);
  keep(frame, { screen: id, name: d.name, section: d.section, hash: d.hash, rows: d.rows, layers: layersOf(frame, keys) });
  out.screens++;
}

// One canvas section per section of the list, ten screens a row; a screen uploaded before is replaced where it stands,
// unless a person changed it: then it stays, and the new one goes to the end of its section.
const GAP = 80;
const before = {};   // the screens uploaded earlier, by id
for (const n of page.findAllWithCriteria({ types: ['FRAME'], sharedPluginData: { namespace: NS, keys: ['screen'] } }))
  if (!n.getSharedPluginData(NS, 'left') && !placed.some(([f]) => f === n)) before[n.getSharedPluginData(NS, 'screen')] = n;
const fit = (box) => { if (box.type === 'SECTION') box.resizeWithoutConstraints(Math.max(...box.children.map((n) => n.x + n.width)) + GAP, Math.max(...box.children.map((n) => n.y + n.height)) + GAP); };
const makeRoom = (list, below, by) => { for (const n of list) if (n.y >= below) n.y += by; };
const holderOf = (name) => {
  if (!name) return page;
  let box = page.children.find((n) => n.type === 'SECTION' && n.name === name);
  if (!box) {
    box = figma.createSection();
    box.name = name;
    box.x = 0;
    box.y = Math.max(0, ...page.children.filter((n) => n !== box && !placed.some(([f]) => f === n) && !dataFrames.includes(n)).map((n) => n.y + n.height + 2 * GAP));
  }
  return box;
};
for (const [frame, d] of placed) {
  const old = before[frame.getSharedPluginData(NS, 'screen')];
  const byHand = old && changes(old, kept(old)).length;
  const box = old && !byHand ? old.parent : holderOf(d.section), high = box.height;
  if (old && !byHand) {
    const { x, y } = old, more = frame.height - old.height, at = box.children.indexOf(old);
    if (more > 0) makeRoom(box.children.filter((n) => n !== old && n !== frame), y + old.height, more);
    box.insertChild(at, frame);
    frame.x = x; frame.y = y; frame.name = old.name;
    old.remove();
    out.replaced++;
  } else {
    const others = box.children.filter((n) => n !== frame && !placed.some(([f]) => f === n && f.parent === page && box === page) && !dataFrames.includes(n) && n.type === 'FRAME');
    const last = others.length ? others.reduce((a, b) => (b.y > a.y || (b.y === a.y && b.x > a.x) ? b : a)) : null;
    const row = others.filter((n) => n.y === last?.y), full = row.length >= 10;
    if (box !== page) box.appendChild(frame);
    frame.x = last && !full ? last.x + last.width + GAP : box === page ? 0 : GAP;
    frame.y = !last ? GAP : full ? Math.max(...row.map((n) => n.y + n.height)) + GAP : last.y;
    if (byHand) { old.setSharedPluginData(NS, 'left', '1'); frame.name = `${d.name} (새로 올림)`; out.leftAsChanged.push(d.name); }
  }
  fit(box);
  if (box !== page && box.height > high) makeRoom(page.children.filter((n) => n.type === 'SECTION' && n !== box), box.y + high, box.height - high);
}
dataFrames.forEach((f) => f.remove());
for (const k of ['joined', 'broken', 'otherLines', 'lost']) if (out[k].length > 40) out[k] = [...out[k].slice(0, 40), `and ${out[k].length - 40} more`];
return { ...out, seconds: (Date.now() - began) / 1000 };
