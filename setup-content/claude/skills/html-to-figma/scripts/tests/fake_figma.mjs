// A stand-in for the part of Figma's plugin API that read.js and name.js use, so the tests can run those scripts
// without Figma. It is not Figma: it only keeps a tree of layers in memory and follows the documented shapes
// (pages load on request, boxes are absolute, annotations exist on some layer kinds only, links are set with
// setReactionsAsync). A script that passes here still has to be run once against a real file.
//
//   node fake_figma.mjs <canvas.json> <script.js> [<script.js> ...]
// prints a JSON array: the return of each script, run in order on the same canvas.
import { readFileSync } from 'node:fs';

const ANNOTATED = new Set(['FRAME', 'TEXT', 'RECTANGLE', 'ELLIPSE', 'LINE', 'VECTOR', 'COMPONENT', 'INSTANCE']);

class Layer {
  constructor(d, parent) {
    this.id = d.id;
    this.name = d.name;
    this.type = d.type;
    this.parent = parent;
    this.children = (d.children || []).map((c) => new Layer(c, this));
    if (d.type === 'PAGE') return;
    this.x = d.x || 0;
    this.y = d.y || 0;
    this.width = d.w;
    this.height = d.h;
    this.visible = d.visible !== false;
    this.opacity = d.opacity ?? 1;
    this.reactions = d.reactions || [];
    if (d.fills) this.fills = d.fills;
    if (d.type === 'TEXT') this.characters = d.text || '';
    if (d.type === 'FRAME') this.layoutMode = d.layout || 'NONE';
    if (ANNOTATED.has(d.type)) this.annotations = d.annotations || [];
  }
  get absoluteBoundingBox() {
    if (this.type === 'PAGE') return null;
    let x = this.x;
    let y = this.y;
    for (let p = this.parent; p && p.type !== 'PAGE'; p = p.parent) {
      x += p.x;
      y += p.y;
    }
    return { x, y, width: this.width, height: this.height };
  }
  findAll(test) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (!test || test(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  appendChild(n) {
    n.parent.children.splice(n.parent.children.indexOf(n), 1);
    n.parent = this;
    this.children.push(n);
  }
  async loadAsync() {}
  async setReactionsAsync(reactions) {
    this.reactions = reactions;
  }
}

const [canvasFile, ...scripts] = process.argv.slice(2);
const pages = JSON.parse(readFileSync(canvasFile, 'utf8')).pages.map((p) => new Layer({ ...p, type: 'PAGE' }, null));
const figma = {
  root: { type: 'DOCUMENT', children: pages },
  async getNodeByIdAsync(id) {
    for (const p of pages) {
      if (p.id === id) return p;
      const hit = p.findAll((n) => n.id === id)[0];
      if (hit) return hit;
    }
    return null;
  },
  notify() {
    throw new Error('not implemented');
  },
  set currentPage(_) {
    throw new Error('Setting figma.currentPage is not supported');
  },
};

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const returns = [];
for (const file of scripts) {
  const run = new AsyncFunction('figma', readFileSync(file, 'utf8'));
  // use_figma hands the return back as JSON: what cannot be written as JSON would fail there too
  returns.push(JSON.parse(JSON.stringify(await run(figma))));
}
process.stdout.write(JSON.stringify(returns));
