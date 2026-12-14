// Figma to HTML: one frame as a picture, for the cropped pictures of the preflight review page and as the reference of
// the placement check. Read-only. `figma_to_html.py figma-js --shots` writes this text with the frame's id in place of
// __CFG__; run the written file with use_figma and save what it returns, as it is, as JSON beside the read.
// The picture comes back as base64 text because a tool result holds text; `preflight --shots` decodes it.
const C = __CFG__;
const n = await figma.getNodeByIdAsync(C.id);
if (!n) return { error: 'no node ' + C.id };
const bytes = await n.exportAsync({ format: C.format, constraint: { type: 'SCALE', value: C.scale } });
return { shot: n.id, name: n.name, w: n.width, h: n.height, scale: C.scale, format: C.format, b64: figma.base64Encode(bytes) };
