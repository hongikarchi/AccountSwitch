/* The measuring code of the post-build check (../../references/rules.md, section 7).
   fth_check.py reads this file and hands it to Playwright's page.evaluate with one argument; `arg.mode` says what to
   measure. It reads the page and scrolls it, nothing else. Every box is [x, y, w, h] in CSS px from the page's top
   left (the rect plus the scroll offset), so it fits the full-page capture. Thresholds arrive in `arg`; none is
   written here, and the wording of a finding is fth_check.py's. */
(arg) => {
  const doc = document;
  const win = window;
  const html = doc.documentElement;
  const pg = arg.page || {};
  const isDoc = pg.kind === 'document';

  const NEST = 'a[href], button, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';
  const CLICK = 'a[href], button, [onclick], [role=button]';
  const TOUCH = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [onclick]';
  const INK = 'a[href], button, [role=button], [onclick], [data-target], input, select, textarea, label, summary';
  const BODY = 'p, li, td, th, dd, dt, blockquote, label, a, span, div';
  const PAINTED = 'img, svg, video, canvas, input, select, textarea';
  const NO_TEXT = /^(script|style|noscript|template|title|option|textarea)$/i;

  const r1 = (v) => Math.round(v * 10) / 10;
  const rectOf = (el) => el.getBoundingClientRect();
  const boxOf = (r) => [r1(r.left + win.scrollX), r1(r.top + win.scrollY), r1(r.width), r1(r.height)];
  // Rendered, whatever its opacity: an invisible link is still a click area, which is the fault P1 and P11 look for.
  const shown = (el) => {
    const r = rectOf(el);
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible';
  };
  const live = (el) => shown(el) && getComputedStyle(el).pointerEvents !== 'none';
  const one = (el) => {
    if (el.id) return '#' + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/)[0];
    return cls ? tag + '.' + cls : tag;
  };
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 3; e = e.parentElement) {
      parts.unshift(one(e));
      if (e.id) break;
    }
    return parts.join(' > ');
  };
  const desc = (el) => ({
    id: el.id || null,
    tag: el.tagName.toLowerCase(),
    layer: el.id || pathOf(el),
    box: shown(el) ? boxOf(rectOf(el)) : null,
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40),
  });
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
  const resolve = (href) => {
    try {
      return new URL(href, win.location.href).href;
    } catch (e) {
      return null;
    }
  };

  // A document page is one <main> of a deck; everything is judged inside it. A screen is the whole document.
  const mains = [...doc.querySelectorAll('main.fth-page')];
  const root = isDoc
    ? mains.find((m) => m.dataset.page === pg.name) || mains.find((m) => m.id === (pg.anchor || pg.name)) || null
    : html;
  const scope = root || html;
  const all = (sel) => [...scope.querySelectorAll(sel)];
  const stage = isDoc && root ? root.querySelector('.fth-stage') : null;
  const byId = new Map((pg.elements || []).map((e) => [e.id, e]));
  const find = (id) => (root && root.id === id ? root : scope.querySelector('#' + CSS.escape(id)));

  // --- paint: what a person can see of an interactive element (P11's "link ink") -------------------------------
  const alpha = (color) => {
    if (!color || color === 'transparent') return 0;
    const m = color.startsWith('rgba(') ? /,\s*([\d.]+)\s*\)$/.exec(color) : /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
    if (!m) return 1;
    return m[2] ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
  };
  const fills = (cs) => {
    if (cs.backgroundImage !== 'none' || alpha(cs.backgroundColor) > 0.05) return true;
    return ['Top', 'Right', 'Bottom', 'Left'].some(
      (s) =>
        parseFloat(cs['border' + s + 'Width']) > 0 &&
        cs['border' + s + 'Style'] !== 'none' &&
        alpha(cs['border' + s + 'Color']) > 0.05,
    );
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity);
    return o;
  };
  const hulls = new Map();
  // The box around everything the element paints: its own fill or border, its pictures, its text. A link that paints
  // nothing has no hull at all, and that is how an invisible click area is told from a visible one.
  const hullOf = (owner) => {
    if (hulls.has(owner)) return hulls.get(owner);
    let h = null;
    const add = (r) => {
      if (r.width <= 0 || r.height <= 0) return;
      if (!h) h = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      h.left = Math.min(h.left, r.left);
      h.top = Math.min(h.top, r.top);
      h.right = Math.max(h.right, r.right);
      h.bottom = Math.max(h.bottom, r.bottom);
    };
    if (opacityOf(owner) >= 0.05) {
      const range = doc.createRange();
      for (const el of [owner].concat([...owner.querySelectorAll('*')].slice(0, 300))) {
        const cs = getComputedStyle(el);
        if (cs.visibility !== 'visible' || parseFloat(cs.opacity) < 0.05) continue;
        if (el.matches(PAINTED) || el.ownerSVGElement || fills(cs)) add(rectOf(el));
        for (const n of el.childNodes) {
          if (n.nodeType !== 3 || !n.nodeValue.trim()) continue;
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) add(r);
        }
      }
    }
    hulls.set(owner, h);
    return h;
  };

  // --- probe: everything that needs no click ------------------------------------------------------------------
  const probe = () => {
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const sr = stage && shown(stage) ? rectOf(stage) : null;
    const k = sr ? sr.width / (stage.offsetWidth || sr.width) : 1;
    const ref = sr ? Math.min(vw * vh, sr.width * sr.height) : vw * vh;
    const out = { vw, vh, sw: html.scrollWidth, sh: html.scrollHeight, rootFound: !!root, stageFound: !!sr };

    // P1. A child laid over the page (a stretched cover inside a small link) is click area too, so the box is the
    // element's own together with what hangs out of it.
    const reach = (el) => {
      const r = rectOf(el);
      const u = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      if (getComputedStyle(el).overflow === 'visible') {
        for (const c of [...el.querySelectorAll('*')].slice(0, 200)) {
          const q = rectOf(c);
          if (q.width <= 0 || q.height <= 0) continue;
          u.left = Math.min(u.left, q.left);
          u.top = Math.min(u.top, q.top);
          u.right = Math.max(u.right, q.right);
          u.bottom = Math.max(u.bottom, q.bottom);
        }
      }
      return { left: u.left, top: u.top, width: u.right - u.left, height: u.bottom - u.top };
    };
    out.clicks = all(CLICK)
      .filter(live)
      .map((el) => {
        const r = reach(el);
        return Object.assign(desc(el), { box: boxOf(r), share: (r.width * r.height) / ref });
      })
      .filter((c) => c.share > arg.cover);

    // P2
    out.nested = all(NEST)
      .filter((el) => el.parentElement && el.parentElement.closest(NEST))
      .map((el) => Object.assign(desc(el), { outer: desc(el.parentElement.closest(NEST)).layer }));

    // P3. A picture inside a drawing or inside something hidden from assistive technology is a piece, not a picture.
    const apart = (el) => el.parentElement && el.parentElement.closest('[role=img], [aria-hidden="true"]');
    const recorded = (el) => {
      for (let e = el; e; e = e.parentElement) if (e.id && byId.has(e.id)) return byId.get(e.id).alt === '';
      return false;
    };
    out.pictures = all('img')
      .filter((el) => shown(el) && !apart(el))
      .map((el) => {
        const src = el.getAttribute('src') || el.currentSrc || '';
        let file = /^data:/i.test(src) ? el.dataset.file || '' : src.split(/[?#]/)[0].split('/').pop();
        try {
          file = decodeURIComponent(file);
        } catch (e) {
          // keep the name as written
        }
        const role = (el.getAttribute('role') || '').toLowerCase();
        const marked = role === 'presentation' || role === 'none' || el.getAttribute('aria-hidden') === 'true';
        return Object.assign(desc(el), {
          file,
          hasAlt: el.hasAttribute('alt'),
          alt: el.getAttribute('alt') || '',
          decorative: marked || recorded(el),
        });
      });
    out.drawings = all('[role=img]')
      .filter((el) => el.tagName.toLowerCase() !== 'img' && shown(el) && !apart(el))
      .map((el) => {
        const refs = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
        const named = refs.map((id) => doc.getElementById(id)).map((t) => (t ? t.textContent : '')).join(' ');
        const title = el.querySelector(':scope > title');
        const own = (el.getAttribute('aria-label') || '').trim();
        const label = own || (refs.length ? named.trim() : '') || (title ? title.textContent.trim() : '');
        return Object.assign(desc(el), { label });
      });

    // P4. In a deck every page shares the document: an id is reported on the page that holds one of its elements,
    // and ids outside every page on the file's first page, so one fault is not listed once per page.
    const ids = new Map();
    for (const el of doc.querySelectorAll('[id]')) if (el.id) ids.set(el.id, (ids.get(el.id) || []).concat([el]));
    const loose = (els) => pg.first && !els.some((el) => el.closest('main.fth-page'));
    const mine = (els) => !isDoc || !root || els.some((el) => root.contains(el)) || loose(els);
    out.dups = [...ids]
      .filter(([, els]) => els.length > 1 && mine(els))
      .map(([id, els]) => ({ id, n: els.length, boxes: els.filter(shown).slice(0, 2).map((el) => boxOf(rectOf(el))) }));

    // P6. The outermost elements that stick out past the right edge and are not held by a scrolling or clipping box.
    out.wide = [];
    if (html.scrollWidth > vw + 1) {
      const held = (el) => {
        for (let a = el.parentElement; a && a !== doc.body; a = a.parentElement) {
          if (getComputedStyle(a).overflowX !== 'visible') return true;
        }
        return false;
      };
      const past = (el) => rectOf(el).right + win.scrollX > vw + 1;
      const outs = new Set([...doc.body.querySelectorAll('*')].filter((el) => past(el) && shown(el) && !held(el)));
      out.wide = [...outs]
        .filter((el) => !outs.has(el.parentElement))
        .map((el) => Object.assign(desc(el), { right: r1(rectOf(el).right + win.scrollX) }))
        .sort((a, b) => b.right - a.right)
        .slice(0, 3);
    }

    // P7
    const texts = all('*').filter((el) => !NO_TEXT.test(el.tagName) && ownText(el) && shown(el));
    const cuts = (cs) => ({
      x: cs.overflowX === 'hidden' || cs.overflowX === 'clip',
      y: cs.overflowY === 'hidden' || cs.overflowY === 'clip',
    });
    const spanX = (el) => {
      const range = doc.createRange();
      let lo = Infinity;
      let hi = -Infinity;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.nodeValue.trim()) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          if (r.width <= 0) continue;
          lo = Math.min(lo, r.left);
          hi = Math.max(hi, r.right);
        }
      }
      return [lo, hi];
    };
    // Text cut by a box around it (a Figma frame that clips its content, a page that hides its sideways overflow).
    // Sideways the glyphs' own extent is compared; downwards the element's box, because a glyph's measured height
    // is the font's, taller than its line. Text wholly outside the box, or in a box of no size, is hidden on
    // purpose (a slide waiting its turn, a closed panel) and is left alone.
    const outer = (el, cs) => {
      if (cs.position === 'fixed') return null;
      const [lo, hi] = spanX(el);
      const er = rectOf(el);
      let pending = cs.position === 'absolute';
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        const page = a === doc.body || a === html;
        const holds = s.position !== 'static' || s.transform !== 'none';
        if (pending && !holds && !page) continue;   // not the containing block of an absolute box: it does not clip it
        if (holds) pending = false;
        const c = cuts(s);
        if (c.x || c.y) {
          const ar = page ? { left: 0, right: html.clientWidth, top: -Infinity, bottom: Infinity } : rectOf(a);
          if (!page && (ar.width < 4 || ar.height < 4)) return null;
          const seenX = Math.min(hi, ar.right) - Math.max(lo, ar.left);
          const seenY = Math.min(er.bottom, ar.bottom) - Math.max(er.top, ar.top);
          if (seenX < 4 || seenY < 4) return null;
          const dx = c.x ? Math.max(hi - ar.right, ar.left - lo) : 0;
          const dy = c.y && !page && cs.display !== 'inline' ? Math.max(er.bottom - ar.bottom, ar.top - er.top) : 0;
          const how = dx > 1.5 ? 'outer-x' : 'outer-y';
          if (dx > 1.5 || dy > 1.5) return { how, by: Math.max(dx, dy), inside: desc(a).layer };
        }
        if (s.position === 'fixed') return null;
        if (s.position === 'absolute') pending = true;
      }
      return null;
    };
    out.clipped = [];
    for (const el of texts) {
      const cs = getComputedStyle(el);
      const c = cuts(cs);
      let cut = null;
      if (el.clientWidth >= 4 && el.clientHeight >= 4) {
        if (c.x && el.scrollWidth > el.clientWidth + 1) {
          const how = cs.textOverflow === 'ellipsis' ? 'ellipsis' : 'x';
          cut = { how, by: el.scrollWidth - el.clientWidth, inside: null };
        } else if (c.y && el.scrollHeight > el.clientHeight + 1) {
          cut = { how: 'y', by: el.scrollHeight - el.clientHeight, inside: null };
        }
      }
      cut = cut || outer(el, cs);
      if (cut) out.clipped.push(Object.assign(desc(el), { how: cut.how, by: r1(cut.by), inside: cut.inside }));
    }

    // P8 on a screen at phone and pad widths, P9 at a phone width only (fth_check.py decides: arg.touch, arg.text).
    out.small = [];
    out.overlaps = [];
    out.tiny = [];
    if (arg.touch) {
      // A box under 2 px is for the keyboard only (a skip link shown on focus); a finger cannot meet it at all.
      // A link broken over lines is judged piece by piece: the box around all its lines covers its neighbours.
      const pieces = (el) => {
        const rs = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        return rs.length > 1 ? rs : [rectOf(el)];
      };
      const targets = all(TOUCH)
        .filter(live)
        .map((el) => ({ el, r: rectOf(el), parts: pieces(el) }))
        .filter((t) => t.r.width >= 2 && t.r.height >= 2)
        .slice(0, 400);
      out.small = targets
        .filter((t) => t.r.width < arg.touchMin - 0.5 || t.r.height < arg.touchMin - 0.5)
        .map((t) => Object.assign(desc(t.el), { w: r1(t.r.width), h: r1(t.r.height) }));
      for (let i = 0; i < targets.length; i++) {
        for (let j = i + 1; j < targets.length; j++) {
          const a = targets[i];
          const b = targets[j];
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          let worst = null;
          for (const p of a.parts) {
            for (const q of b.parts) {
              const left = Math.max(p.left, q.left);
              const top = Math.max(p.top, q.top);
              const width = Math.min(p.right, q.right) - left;
              const height = Math.min(p.bottom, q.bottom) - top;
              if (width <= 1 || height <= 1) continue;
              if (!worst || width * height > worst.width * worst.height) worst = { left, top, width, height };
            }
          }
          if (!worst) continue;
          out.overlaps.push({ a: desc(a.el), b: desc(b.el), w: r1(worst.width), h: r1(worst.height), box: boxOf(worst) });
        }
      }
    }
    if (arg.text) {
      const sizes = new Map();
      const note = (kind, el) => {
        const px = parseFloat(getComputedStyle(el).fontSize);
        if (!(px < arg.textMin)) return;
        const key = kind + ' ' + px;
        const g = sizes.get(key) || { kind, px: r1(px), n: 0, first: desc(el) };
        g.n += 1;
        sizes.set(key, g);
      };
      const big = (el) => rectOf(el).width >= 2 && rectOf(el).height >= 2;
      texts.filter((el) => el.matches(BODY) && big(el)).forEach((el) => note('text', el));
      all('input, select, textarea')
        .filter((el) => shown(el) && !/^(hidden|checkbox|radio|range|color|file|image)$/.test(el.type))
        .forEach((el) => note('field', el));
      out.tiny = [...sizes.values()];
    }

    // P10. A heuristic over the style rules: a :hover rule that shows or opens something, with no twin for focus.
    // A rule that only fades or moves the hovered element itself is feedback, not a reveal, and is not listed.
    const REVEAL = ['display', 'visibility', 'opacity', 'max-height', 'height', 'clip-path', 'transform'];
    const FEEDBACK = ['opacity', 'transform'];
    const split = (text) => {
      const parts = [];
      let depth = 0;
      let cur = '';
      for (const ch of text) {
        if (ch === '(' || ch === '[') depth += 1;
        if (ch === ')' || ch === ']') depth -= 1;
        if (ch === ',' && !depth) {
          parts.push(cur);
          cur = '';
        } else cur += ch;
      }
      parts.push(cur);
      return parts.map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean);
    };
    const guard = (text) => /hover\s*:\s*hover/.test(text || '');
    const known = new Set();
    const hovers = [];
    const walk = (rules, guarded) => {
      for (const rule of rules) {
        if (rule.selectorText && rule.style) {
          for (const s of split(rule.selectorText)) {
            known.add(s);
            if (s.includes(':hover') && !guarded) hovers.push({ s, style: rule.style });
          }
        }
        let inner = null;
        try {
          inner = rule.cssRules;
        } catch (e) {
          inner = null;
        }
        if (inner && inner.length) walk(inner, guarded || guard(rule.conditionText));
      }
    };
    for (const sheet of doc.styleSheets) {
      let rules = null;
      try {
        rules = sheet.cssRules;   // a sheet from another origin throws here; it cannot be read, so it is skipped
      } catch (e) {
        continue;
      }
      walk(rules, guard(sheet.media && sheet.media.mediaText));
    }
    const plain = (text) => text.replace(/::[\w-]+/g, '').replace(/:hover/g, '');
    const first = (text) => {
      try {
        return scope.querySelector(plain(text));
      } catch (e) {
        return null;
      }
    };
    out.hover = [];
    const told = new Set();
    for (const { s, style } of hovers) {
      if (told.has(s)) continue;
      const after = s.slice(s.lastIndexOf(':hover') + 6);
      const other = /[\s>+~]/.test(after) || after.includes('::');
      const props = REVEAL.filter((p) => style.getPropertyValue(p) && (other || !FEEDBACK.includes(p)));
      if (!props.length) continue;
      if ([':focus', ':focus-within', ':focus-visible'].some((f) => known.has(s.split(':hover').join(f)))) continue;
      const hit = first(s);
      if (!hit) continue;   // the rule matches nothing on this page
      const from = first(s.slice(0, s.lastIndexOf(':hover')));
      const seen = [hit, from].find((el) => el && shown(el));
      told.add(s);
      out.hover.push({ selector: s, props, box: seen ? boxOf(rectOf(seen)) : null, layer: desc(from || hit).layer });
    }

    // P12
    out.missing = (pg.elements || []).filter((e) => !find(e.id)).map((e) => e.id);
    out.unmarked = [];   // the element is there, but does not carry its layer's node id
    for (const e of pg.elements || []) {
      const el = e.node ? find(e.id) : null;
      if (el && el.getAttribute('data-node-id') !== e.node) {
        out.unmarked.push({ id: e.id, want: e.node, got: el.getAttribute('data-node-id'), box: shown(el) ? boxOf(rectOf(el)) : null });
      }
    }

    // P13. The stage is scaled as a whole, so a rect divided by that scale is in the stage's own (Figma) units.
    out.placed = [];
    if (arg.place && sr) {
      for (const e of pg.elements || []) {
        const el = e.pc ? find(e.id) : null;
        if (!el) continue;
        if (!shown(el)) {
          out.placed.push({ id: e.id, want: e.pc, got: null, off: null, box: null });
          continue;
        }
        const r = el === root || el.contains(stage) ? sr : rectOf(el);
        const got = [(r.left - sr.left) / k, (r.top - sr.top) / k, r.width / k, r.height / k].map(r1);
        const off = Math.max(...got.map((v, i) => Math.abs(v - e.pc[i])));
        if (off > arg.tol) out.placed.push({ id: e.id, want: e.pc, got, off: r1(off), box: boxOf(rectOf(el)) });
      }
    }

    // P11 (a): the links to press, by their place among every a[href] of the document, which a reload keeps.
    out.links = [...doc.querySelectorAll('a[href]')]
      .map((el, i) => ({ el, i }))
      .filter((x) => scope.contains(x.el) && shown(x.el))
      .map((x) => {
        const m = byId.get(x.el.id);
        const raw = x.el.getAttribute('href');
        return Object.assign(desc(x.el), {
          i: x.i,
          raw,
          href: typeof x.el.href === 'string' ? x.el.href : resolve(raw),
          download: x.el.hasAttribute('download'),
          map: m && m.href != null ? resolve(m.href) : null,
        });
      });
    return out;
  };

  // --- locate: bring one link into view and say where to press it -----------------------------------------------
  const locate = () => {
    const el = doc.querySelectorAll('a[href]')[arg.i];
    if (!el || !shown(el)) return { gone: true };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const mid = (r) => [r.left + r.width / 2, r.top + r.height / 2];
    // A link broken over two lines has its box's centre on other text; its largest piece is tried as well.
    const parts = [...el.getClientRects()]
      .filter((r) => r.width > 0 && r.height > 0)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    const inView = ([x, y]) => x >= 0 && y >= 0 && x < win.innerWidth && y < win.innerHeight;
    const tries = [mid(rectOf(el))].concat(parts.slice(0, 1).map(mid)).filter(inView);
    if (!tries.length) return { off: true };
    for (const [x, y] of tries) {
      const top = doc.elementFromPoint(x, y);
      if (top && (top === el || el.contains(top))) return { ok: true, x, y };
    }
    const top = doc.elementFromPoint(tries[0][0], tries[0][1]);
    return { ok: false, x: tries[0][0], y: tries[0][1], cover: top ? desc(top) : null };
  };

  // --- grid: which points of the viewport are empty space (P11 b) --------------------------------------------
  const grid = () => {
    win.scrollTo({ top: arg.y, left: 0, behavior: 'instant' });
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    // Every interactive element a person can see, by its whole box: the box is the click area (rules F2), padding
    // and all, whether or not the element fills it. A point within NEAR px of a box is not empty space either: a
    // scaled stage puts boxes on fractions of a px, and a click a fraction outside a box still presses it.
    const NEAR = 2;
    const seen = [];
    for (const el of doc.querySelectorAll(INK)) {
      const r = rectOf(el);
      if (r.width <= 0 || r.height <= 0 || getComputedStyle(el).visibility !== 'visible') continue;
      if (r.right < -NEAR || r.bottom < -NEAR || r.left > vw + NEAR || r.top > vh + NEAR) continue;
      const h = hullOf(el);
      if (!h) continue;   // it paints nothing: an invisible click area, which is what the clicks are looking for
      seen.push({
        left: Math.min(r.left, h.left) - NEAR,
        top: Math.min(r.top, h.top) - NEAR,
        right: Math.max(r.right, h.right) + NEAR,
        bottom: Math.max(r.bottom, h.bottom) + NEAR,
      });
    }
    const points = [];
    for (let r = 0; r < arg.rows; r++) {
      for (let c = 0; c < arg.cols; c++) {
        const x = Math.round((vw * (c + 0.5)) / arg.cols);
        const y = Math.round((vh * (r + 0.5)) / arg.rows);
        const els = doc.elementsFromPoint(x, y);
        const ink = seen.some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
        const on = els.length ? els[0].closest(INK) : null;   // what a click at this point would press
        points.push({
          x,
          y,
          ink,
          on: on ? Object.assign(desc(on), { go: on.matches('a[href], [data-target], [onclick]') }) : null,
        });
      }
    }
    return { y: win.scrollY, points };
  };

  // --- boxes: each element's place, for `measure` ----------------------------------------------------------------
  const boxes = () =>
    arg.ids.map((id) => {
      const el = doc.getElementById(id);
      return el && shown(el) ? boxOf(rectOf(el)) : null;
    });

  const modes = { probe, locate, grid, boxes };
  return modes[arg.mode]();
}
