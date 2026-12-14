// A stand-in for the part of Figma's plugin API that read.js and name.js use, so the tests can run those scripts
// without Figma. It is not Figma: it keeps a tree of layers in memory, loaded from a canvas file that was read from
// a real Figma page (examples/fixtures/canvas.json; references/formats.md says how), and follows what was measured
// there on 2026-12-10: pages load on request, boxes are absolute, a moved frame carries its layers along, every
// layer kind of a captured page takes annotations, links are set with setReactionsAsync, a text layer whose font
// Figma does not have says so; and on 2026-12-14, that a flow starts only on a top-level frame of its page. A script that passes here was also run against the real page: the saved returns in
// examples/fixtures are the real ones, and the tests hold the stand-in to them.
//
//   node fake-figma.mjs <canvas.json> <script.js> [<script.js> ...]
// prints a JSON array: the return of each script, run in order on the same canvas. With FAKE_FIGMA_STATS=1 set it also
// writes to stderr, per script, how many layers its findAll calls went through (`visited`) and how long it ran (`ms`):
// how much of the page a script reads, which is what makes a read slow in Figma (issue #197).
import { readFileSync } from 'node:fs';

const mixed = Symbol('mixed');
const stats = { visited: 0 };

class Layer {
  constructor(d, parent) {
    this.id = d.id;
    this.name = d.name;
    this.type = d.type;
    this.parent = parent;
    if (d.type !== 'PAGE') {
      // `abs` is the box on the page when the canvas was read; a top-level layer also has its own x and y, and
      // moving it moves everything inside by the same amount
      this.abs = d.abs;
      this.top = parent.type === 'PAGE' ? this : parent.top;
      if (this.top === this) {
        this.x = d.x ?? d.abs[0];
        this.y = d.y ?? d.abs[1];
      }
      this.width = d.abs[2];
      this.height = d.abs[3];
      this.visible = d.visible !== false;
      this.opacity = d.opacity ?? 1;
      this.reactions = d.reactions || [];
      if (d.fills) this.fills = d.fills;
      if (d.type === 'TEXT') {
        this.characters = d.text || '';
        this.hasMissingFont = Boolean(d.missing);
        this.fontName = d.missing ? { family: d.missing, style: 'Regular' } : mixed;
      }
      if (d.type === 'FRAME') this.layoutMode = d.layout || 'NONE';
      if (!d.noAnnotations) this.annotations = d.annotations || [];
    }
    this.children = (d.children || []).map((c) => new Layer(c, this));
    if (d.type === 'PAGE') this._flows = (d.flows || []).map(([nodeId, name]) => ({ nodeId, name }));
  }
  // a page's prototype flows, as measured on 2026-12-14: a start must be a top-level frame of the page
  get flowStartingPoints() {
    return this._flows.map((f) => ({ ...f }));
  }
  set flowStartingPoints(list) {
    for (const f of list) {
      const n = this._find((x) => x.id === f.nodeId)[0];
      if (!n) throw new Error('in set_flowStartingPoints: Can only set flow starting point with valid nodeId');
      if (n.parent !== this || n.type !== 'FRAME') {
        throw new Error('in set_flowStartingPoints: Can only set flow starting point that is a top level frame and a valid prototype source (no groups nor immutable or invisible frames)');
      }
    }
    this._flows = list.map((f) => ({ nodeId: f.nodeId, name: f.name }));
  }
  get absoluteBoundingBox() {
    if (this.type === 'PAGE') return null;
    const t = this.top;
    return { x: this.abs[0] + (t.x - t.abs[0]), y: this.abs[1] + (t.y - t.abs[1]), width: this.width, height: this.height };
  }
  getRangeFontName() {
    return this.fontName === mixed ? { family: 'Inter', style: 'Regular' } : this.fontName;
  }
  findAll(test) {
    const out = this._find(test);
    stats.visited += this._find().length;
    return out;
  }
  // the walk itself, not counted: the stand-in's own lookups (getNodeByIdAsync) are an index in Figma
  _find(test) {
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
    // as measured: a navigation goes only to another top-level frame of the same page, and Figma gives every
    // reaction back with both `action` and `actions`
    reactions.forEach((r, i) => {
      for (const a of r.actions) {
        if (a.type !== 'NODE') continue;
        const to = this.top.parent.children.find((n) => n.id === a.destinationId);
        if (!to || to === this.top) {
          throw new Error(`in setReactionsAsync: Reaction at index ${i} was invalid (destination ${a.destinationId} was rejected: for NAVIGATE actions, destinations must be a different top-level frame on the same page)`);
        }
      }
    });
    this.reactions = reactions.map((r) => ({ ...r, action: r.actions[0] }));
  }
}

const [canvasFile, ...scripts] = process.argv.slice(2);
const pages = JSON.parse(readFileSync(canvasFile, 'utf8')).pages.map((p) => new Layer({ ...p, type: 'PAGE' }, null));
const figma = {
  mixed,
  root: { type: 'DOCUMENT', children: pages },
  async getNodeByIdAsync(id) {
    for (const p of pages) {
      if (p.id === id) return p;
      const hit = p._find((n) => n.id === id)[0];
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
const measured = [];
for (const file of scripts) {
  const run = new AsyncFunction('figma', readFileSync(file, 'utf8'));
  stats.visited = 0;
  const t0 = performance.now();
  // use_figma hands the return back as JSON: what cannot be written as JSON would fail there too
  returns.push(JSON.parse(JSON.stringify(await run(figma))));
  measured.push({ visited: stats.visited, ms: Math.round(performance.now() - t0) });
}
process.stdout.write(JSON.stringify(returns));
if (process.env.FAKE_FIGMA_STATS) process.stderr.write(JSON.stringify(measured));
