// A stand-in for what read-layers.js reads of Figma's plugin API, so that the tests can run that script without Figma. It is
// not Figma: a layer here is what the test wrote, and what the test left out is as in a new layer. Nothing can be set.
//
//   node fake-layers.mjs <page.json> <read.js>
// prints { answer, pictures }: what the script returns, and which layers it took a picture of.
import { readFileSync } from 'node:fs';

const [, , file, script] = process.argv;
const FONT = { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16, fills: [], lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PIXELS', value: 0 }, textDecoration: 'NONE', textCase: 'ORIGINAL' };
const NEW = { visible: true, opacity: 1, rotation: 0, x: 0, y: 0, width: 100, height: 20, fills: [], strokes: [], effects: [], layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', layoutPositioning: 'AUTO' };
const EDGES = Object.fromEntries(['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight', 'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius',
  'itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'].map((k) => [k, 0]));
const byId = new Map(), pictures = [];

function made(d) {
  const text = d.type === 'TEXT', { runs, ...own } = d;
  const n = { ...NEW, ...(text ? { ...FONT, textAlignHorizontal: 'LEFT', textAutoResize: 'WIDTH_AND_HEIGHT' } : { ...EDGES, layoutMode: 'NONE', primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN' }), ...own };
  if (!text) n.children = (d.children || []).map(made);
  else n.getStyledTextSegments = (parts) => {
    let start = 0;
    return (runs || [[d.characters.length, {}]]).map(([length, look]) => ({ start, end: (start += length), ...Object.fromEntries(parts.map((p) => [p, look[p] ?? n[p]])) }));
  };
  n.screenshot = async ({ scale }) => { pictures.push([n.name, Math.round(Math.max(n.width, n.height) * scale)]); };
  byId.set(n.id, n);
  return Object.freeze(n);
}

made(JSON.parse(readFileSync(file, 'utf8')));
const figma = {
  getNodeByIdAsync: async (id) => byId.get(id) ?? null,
  setCurrentPageAsync: async () => {},
  base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
};
const AsyncFunction = (async () => {}).constructor;
const answer = await new AsyncFunction('figma', readFileSync(script, 'utf8'))(figma);
process.stdout.write(JSON.stringify({ answer, pictures }));
