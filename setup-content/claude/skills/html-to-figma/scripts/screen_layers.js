// Shared by finish_screens.js and what reads a screen back (screens_to_figma.py puts it in front of them): one layer as
// the parts a person changes, the snapshot kept in the frame, and what differs from it.
const NS = 'screens';
const R = (v) => Math.round(v * 10) / 10;
const color = (p) => (p.type === 'SOLID' ? '#' + ['r', 'g', 'b'].map((k) => Math.round(p.color[k] * 255).toString(16).padStart(2, '0')).join('') + (p.opacity < 1 ? `/${Math.round(p.opacity * 100)}` : '')
  : p.type + ' ' + (p.imageHash || (p.gradientStops || []).map((g) => color({ type: 'SOLID', color: g.color, opacity: g.color.a })).join('>')));
const paints = (list) => (list === figma.mixed ? 'mixed' : (list || []).filter((p) => p.visible !== false).map(color).join(','));
const look = (n) => {
  const auto = n.parent.layoutMode && n.parent.layoutMode !== 'NONE' && n.layoutPositioning !== 'ABSOLUTE';
  const line = paints(n.strokes);
  const v = {
    hidden: n.visible ? undefined : 1, at: auto ? undefined : `${R(n.x)},${R(n.y)}`, size: `${R(n.width)}x${R(n.height)}`, fill: paints(n.fills),
    stroke: line && `${line} ${n.strokeWeight === figma.mixed ? [n.strokeTopWeight, n.strokeRightWeight, n.strokeBottomWeight, n.strokeLeftWeight].join(' ') : R(n.strokeWeight)}`,
    radius: n.cornerRadius === figma.mixed ? [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius].map(R).join(' ') : n.cornerRadius && R(n.cornerRadius),
    opacity: n.opacity < 1 ? R(n.opacity * 100) : undefined,
    shadow: (n.effects || []).filter((e) => e.visible).map((e) => `${e.type} ${e.offset ? `${R(e.offset.x)},${R(e.offset.y)} ` : ''}${R(e.radius)}${e.color ? ` ${color({ type: 'SOLID', color: e.color, opacity: e.color.a })}` : ''}`).join(';'),
  };
  if (n.layoutMode && n.layoutMode !== 'NONE') Object.assign(v, { flow: n.layoutMode, gap: R(n.itemSpacing), padding: [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft].map(R).join(' '), align: `${n.primaryAxisAlignItems} ${n.counterAxisAlignItems}` });
  if (n.type === 'TEXT') {
    const one = (k, f) => (n[k] === figma.mixed ? n.getStyledTextSegments([k]).map((s) => f(s[k])).join('|') : f(n[k]));
    Object.assign(v, {
      text: n.characters, font: one('fontName', (f) => `${f.family}/${f.style}`), 'font-size': one('fontSize', R), 'line-height': one('lineHeight', (l) => (l.unit === 'AUTO' ? 'auto' : R(l.value))),
      'letter-spacing': one('letterSpacing', (l) => R(l.value) + (l.unit === 'PERCENT' ? '%' : '')), 'text-align': n.textAlignHorizontal,
    });
  }
  for (const k of Object.keys(v)) if (v[k] === undefined || v[k] === '' || v[k] === 0) delete v[k];
  return v;
};

const keep = (frame, kept) => {
  const parts = JSON.stringify(kept).match(/[\s\S]{1,30000}/g);   // an entry holds 100 kB, and a Korean letter takes three
  frame.setSharedPluginData(NS, 'screen', kept.screen);
  frame.setSharedPluginData(NS, 'parts', String(parts.length));
  parts.forEach((p, i) => frame.setSharedPluginData(NS, `p${i}`, p));
};
const kept = (frame) => JSON.parse(Array.from({ length: Number(frame.getSharedPluginData(NS, 'parts')) }, (_, i) => frame.getSharedPluginData(NS, `p${i}`)).join(''));
const layersOf = (frame, keys) => {
  const layers = {};
  for (const n of [frame, ...frame.findAll(() => true)]) {
    layers[n.id] = [keys[n.id] || 0, n === frame ? '' : n.parent.id, n === frame ? 0 : n.parent.children.indexOf(n), n.name, look(n)];
    if (n === frame) delete layers[n.id][4].at;   // where a person puts the frame on the canvas is no change of the screen
  }
  return layers;
};
// [[layer id, name, property, before, after], ...]; a new, removed or moved layer has the property '+', '-' or 'order'
const changes = (frame, was) => {
  const now = layersOf(frame, {}), out = [];
  for (const id of new Set([...Object.keys(was.layers), ...Object.keys(now)])) {
    const a = was.layers[id], b = now[id];
    if (!a) out.push([id, b[3], '+', '', b[4].text || '']);
    else if (!b) out.push([id, a[3], '-', a[4].text || '', '']);
    else {
      if (a[1] !== b[1] || a[2] !== b[2]) out.push([id, a[3], 'order', `${a[1]} ${a[2]}`, `${b[1]} ${b[2]}`]);
      for (const k of new Set([...Object.keys(a[4]), ...Object.keys(b[4])])) if (a[4][k] !== b[4][k]) out.push([id, a[3], k, a[4][k] ?? '', b[4][k] ?? '']);
    }
  }
  return out;
};
