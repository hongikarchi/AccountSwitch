// Figma to HTML, document path: a temporary copy of one frame, for a frame whose drawing is too heavy for
// get_design_context (it then answers with metadata only; rules.md section 4).
// This is the one script of the skill that writes to the Figma file, and only this: it adds a copy of the frame far to
// the left of the canvas. The original frame is not changed. In the copy every light layer is renamed
// "<name> #<original id>" (so the code read from the copy names the original layers), and each heavy subtree with no
// text in it (over HEAVY layers: a CAD plot) is swapped for an empty rectangle "__heavy__ #<original id>" at its drawn
// bounds; that subtree is exported whole from the original (export_svg.js). A layer with more than HEAVY direct
// children that also holds text is removed whole in one call and one such rectangle takes its place.
// Delete the copy with heavy_drop.js right after get_design_context has read it, in the same task.
// The heavy subtrees are never walked layer by layer: a walk over thousands of layers runs out of memory.
// `figma_to_html.py figma-js --heavy-copy <frame id>` writes this text with the ids in place of __CFG__.
const C = __CFG__;
const HEAVY = C.heavy;
const page = figma.root.children.find(p => p.name === C.page);
if (!page) return { error: 'no page named ' + C.page };
await figma.setCurrentPageAsync(page);
const F = await figma.getNodeByIdAsync(C.frame);
if (!F) return { error: 'no frame ' + C.frame };
const fx = F.absoluteTransform[0][2], fy = F.absoluteTransform[1][2];
function count(n, cap) { let c = 0; const st = [n]; while (st.length) { const x = st.pop(); c++; if (c > cap) return c; if ('children' in x) for (const k of x.children) st.push(k); } return c; }
const hasText = n => n.type === 'TEXT' || ('findAllWithCriteria' in n && n.findAllWithCriteria({ types: ['TEXT'] }).some(t => t.visible));
const heavy = [], light = [], bulk = [];
(function w(a, path) {
  light.push([a, path]);
  if (!('children' in a)) return;
  if (a !== F && a.children.length > HEAVY) {   // a plot frame with text in it: walk only the children with text
    bulk.push([a, path]);
    a.children.forEach((c, i) => { if (hasText(c)) w(c, path.concat(i)); });
    return;
  }
  a.children.forEach((c, i) => { const p = path.concat(i); if (c.visible && count(c, HEAVY) > HEAVY && !hasText(c)) heavy.push([c, p]); else w(c, p); });
})(F, []);
const copy = F.clone();
page.appendChild(copy);
copy.x = -40000; copy.y = F.y;
const at = path => path.reduce((n, i) => n.children[i], copy);
const cx = copy.absoluteTransform[0][2], cy = copy.absoluteTransform[1][2];
const out = [];
function box(a, p, index) {
  const rb = a.absoluteRenderBounds || a.absoluteBoundingBox;
  const rr = figma.createRectangle();
  p.insertChild(index, rr);
  rr.fills = []; rr.name = '__heavy__ #' + a.id;
  rr.resize(Math.max(rb.width, 0.01), Math.max(rb.height, 0.01));
  const t = rr.absoluteTransform; rr.x += (rb.x - fx + cx) - t[0][2]; rr.y += (rb.y - fy + cy) - t[1][2];
  out.push({ id: a.id, name: a.name, box: [rb.x - fx, rb.y - fy, rb.width, rb.height].map(v => Math.round(v * 100) / 100) });
}
for (const [a, path] of heavy) {
  const b = at(path);
  box(a, b.parent, path[path.length - 1]);   // the same index: the paths of the other layers stay right
  b.remove();
}
const map = {};   // copy id -> original id: text layers come back from get_design_context without their names
for (const [a, path] of light) { const b = path.length ? at(path) : copy; map[b.id] = a.id; if (path.length) b.name = a.name + ' #' + a.id; }
const bulkNodes = bulk.map(([a, path]) => [a, at(path)]);   // resolve every path first: the removals below change indices
for (const [a, b] of bulkNodes.reverse()) {   // after the renames, which need the original indices
  const p = b.parent, i = p.children.indexOf(b);
  b.remove();   // in one removal: removing thousands of children one by one takes many minutes
  box(a, p, i);
}
copy.name = '__fth_read_copy__ ' + F.name;
return { copy: copy.id, frame: F.id, heavy: out, light: light.length, map };
