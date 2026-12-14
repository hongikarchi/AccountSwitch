// Figma to HTML: one layer exported whole as SVG text (a `drawing:` layer too heavy to convert piece by piece, rules.md
// section 4). Read-only. `figma_to_html.py figma-js --svg <node id>` writes this text with the layer's id in place of
// __CFG__; run the written file with use_figma, save what it returns as JSON, and hand that file to `heavy`.
const C = __CFG__;
const n = await figma.getNodeByIdAsync(C.id);
if (!n) return { error: 'no node ' + C.id };
const b = n.absoluteRenderBounds || n.absoluteBoundingBox;
const svg = await n.exportAsync({ format: 'SVG_STRING', svgIdAttribute: false });
return { exported: n.id, name: n.name, w: b ? b.width : n.width, h: b ? b.height : n.height, svg };
