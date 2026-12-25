// Runs in the page (screens_to_figma.py, `freeze`): the screen as the browser shows it, as plain elements that carry
// their own computed styles, so that several screens fit into one document and nothing depends on the app's CSS,
// scripts, window or shadow roots.
// The browser's own line ends are written into the texts, as Figma ends lines by other rules, and what a clamped text hides
// is cut off; so nothing has to be put right in Figma.
// Returns { html, styles, urls, faces, shots, fonts, height, paint, notes }: `html` names a style by `class="§n§"`, a file by
// `⟪u:n⟫` and a picture still to be taken by `⟪s:n⟫`; the caller replaces them. `data-box` is where the app has the element.
async () => {
  const SKIP = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'title', 'head', 'base', 'source', 'track', 'param']);
  const VOID = new Set(['img', 'br', 'wbr', 'hr', 'input', 'col']);
  const INHERITED = new Set(('color font-family font-size font-style font-weight font-stretch font-variant-caps font-variant-numeric font-feature-settings '
    + 'font-variation-settings font-kerning letter-spacing word-spacing line-height text-align text-align-last text-indent text-transform text-shadow '
    + 'text-wrap-mode text-wrap-style white-space-collapse word-break overflow-wrap line-break hyphens tab-size direction visibility list-style-type '
    + 'list-style-position list-style-image border-collapse border-spacing caption-side empty-cells quotes accent-color color-scheme '
    + '-webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width -webkit-font-smoothing text-underline-position').split(' '));
  const OWN = new Set(('display position top right bottom left z-index float clear box-sizing width height min-width min-height max-width max-height '
    + 'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left overflow-x overflow-y overflow-clip-margin '
    + 'border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style '
    + 'border-top-color border-right-color border-bottom-color border-left-color border-top-left-radius border-top-right-radius border-bottom-left-radius '
    + 'border-bottom-right-radius border-image-source border-image-slice border-image-width border-image-outset border-image-repeat '
    + 'outline-width outline-style outline-color outline-offset background-color background-image background-position-x background-position-y background-size '
    + 'background-repeat background-clip background-origin background-attachment background-blend-mode mix-blend-mode isolation opacity box-shadow filter backdrop-filter '
    + 'clip-path mask-image mask-position mask-size mask-repeat mask-mode mask-composite mask-origin mask-clip transform transform-origin rotate scale translate transform-style perspective '
    + 'flex-direction flex-wrap flex-grow flex-shrink flex-basis order align-items align-self align-content justify-content justify-items justify-self '
    + 'row-gap column-gap grid-template-columns grid-template-rows grid-template-areas grid-auto-flow grid-auto-columns grid-auto-rows grid-row-start '
    + 'grid-row-end grid-column-start grid-column-end column-count column-width column-rule-width column-rule-style column-rule-color '
    + 'vertical-align text-overflow text-decoration-line text-decoration-style text-decoration-color text-decoration-thickness text-underline-offset '
    + 'unicode-bidi -webkit-line-clamp -webkit-box-orient -webkit-box-align -webkit-box-pack object-fit object-position aspect-ratio table-layout appearance resize '
    + 'contain fill stroke stroke-width').split(' '));
  const SVG_PROPS = 'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity transform display visibility font-family font-size font-weight text-anchor dominant-baseline letter-spacing stop-color stop-opacity mix-blend-mode'.split(' ');
  const notes = new Set(), families = new Set(), styles = [], styleIndex = new Map(), urls = [], shots = [];
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const url = (u) => { let i = urls.indexOf(u); if (i < 0) i = urls.push(u) - 1; return `⟪u:${i}⟫`; };
  const files = (css) => css.replace(/url\((?!["']?(?:data:|#|⟪))(["']?)(.*?)\1\)/g, (_, q, u) => `url("${url(new URL(u, document.baseURI).href)}")`);
  const styleRef = (decls) => {
    if (!styleIndex.has(decls)) styleIndex.set(decls, styles.push(decls) - 1);
    return ` class="§${styleIndex.get(decls)}§"`;
  };

  const R = (v) => Math.round(v * 10) / 10;
  const boxed = (el) => { const b = el.getBoundingClientRect(); return ` data-box="${[b.x + scrollX, b.y + scrollY, b.width, b.height].map(R).join(' ')}"`; };

  // What the browser gives an element of this kind before any style of the page.
  const blank = document.createElement('iframe');
  blank.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;border:0;visibility:hidden';
  document.documentElement.append(blank);
  blank.contentDocument.write('<!doctype html><body></body>');
  const plain = new Map();
  const defaults = (tag, type) => {
    const k = `${tag} ${type || ''}`;
    if (!plain.has(k)) {
      const e = blank.contentDocument.createElement(tag);
      if (type) e.setAttribute('type', type);
      blank.contentDocument.body.append(e);
      plain.set(k, read(e));
      e.remove();
    }
    return plain.get(k);
  };
  const read = (el) => {
    const m = {}, map = el.computedStyleMap();
    for (const p of OWN) m[p] = map.get(p)?.toString();
    for (const p of INHERITED) m[p] = map.get(p)?.toString();
    return m;
  };
  const readPseudo = (el, which) => {
    const m = {}, cs = getComputedStyle(el, which);
    for (const p of OWN) m[p] = cs.getPropertyValue(p) || undefined;
    for (const p of INHERITED) m[p] = cs.getPropertyValue(p) || undefined;
    return m;
  };
  // Written on every form control: the browser's own sheet gives these there, so what is left out does not come from the parent.
  const PAINTED = Object.fromEntries([...[...OWN].filter((p) => /^(border-|background-color)/.test(p)), ...INHERITED].map((p) => [p, null]));
  const root0 = read(blank.contentDocument.body);
  const normal = {};
  const lineHeight = (cs) => {   // what `normal` comes to with this font, as Figma would take another
    const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if (!normal[font]) {
      const e = document.createElement('div');
      e.style.cssText = `all:initial;position:absolute;visibility:hidden;font:${font}`;
      e.textContent = '가A';
      document.body.append(e);
      normal[font] = `${e.getBoundingClientRect().height}px`;
      e.remove();
    }
    return normal[font];
  };
  const difference = (s, base, parent) => {
    let out = '';
    for (const p of OWN) if (s[p] !== undefined && s[p] !== base[p]) out += `${p}:${s[p]};`;
    for (const p of INHERITED) if (s[p] !== undefined && (s[p] !== parent[p] || base[p] !== root0[p])) out += `${p}:${s[p]};`;
    return files(out);
  };

  // The name a person gave the part in code: an attribute, else the component that drew it (React and Vue keep it on the element).
  const component = (el) => {
    const named = el.getAttribute('data-component') || el.getAttribute('data-name');
    if (named) return named;
    const vue = el.__vueParentComponent;
    if (vue && vue.subTree?.el === el) return vue.type.__name || vue.type.name;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key && el[key].return;
    while (f && typeof f.type === 'object' && f.type && !f.type.render && !f.type.type) f = f.return;
    const t = f && typeof f.type !== 'string' && (f.type?.render || f.type?.type || f.type), name = t && (t.displayName || t.name);
    return name && name.length > 2 ? name : '';
  };
  const label = (el) => {   // the layer's name in Figma, which itself names what has none by its tag
    const name = component(el) || el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('data-testid')
      || (/^(button|a)$/.test(el.localName) && el.textContent.replace(/\s+/g, ' ').trim()) || (/^[a-z][\w-]{2,}$/i.test(el.id) && el.id);
    return (name ? ` aria-label="${esc(name.slice(0, 60))}"` : '') + boxed(el);
  };

  const inline = (el) => getComputedStyle(el).display === 'inline' && !['img', 'svg', 'input', 'select', 'textarea', 'button', 'canvas', 'video'].includes(el.localName);
  const onlyText = (el) => [...el.childNodes].every((n) => n.nodeType !== 1 || (inline(n) && !n.shadowRoot && onlyText(n)));
  const PRIVATE = /^[\s\ue000-\uf8ff]+$/;
  const shot = (el, what) => { el.setAttribute('data-shot', shots.length); return `⟪s:${shots.push(what) - 1}⟫`; };

  const drawSvg = (el) => {
    const copy = el.cloneNode(true), from = [el, ...el.querySelectorAll('*')], to = [copy, ...copy.querySelectorAll('*')];
    const plainSvg = blank.contentDocument.body.appendChild(blank.contentDocument.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const base = plainSvg.appendChild(blank.contentDocument.createElementNS('http://www.w3.org/2000/svg', 'g'));
    const b = getComputedStyle(base);
    from.forEach((f, i) => {
      const cs = getComputedStyle(f), t = to[i];
      if (i) t.setAttribute('style', SVG_PROPS.filter((p) => cs.getPropertyValue(p) !== b.getPropertyValue(p) || f.style.getPropertyValue(p)).map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'));
      t.removeAttribute('class');
      if (f.localName === 'image' && f.href.baseVal) t.setAttribute('href', url(new URL(f.href.baseVal, document.baseURI).href));
      if (f.localName !== 'use') return;
      const target = f.href.baseVal.startsWith('#') && document.getElementById(f.href.baseVal.slice(1));
      if (!target) { notes.add(`<use> of ${f.href.baseVal} not found`); return; }
      const g = document.createElementNS('http://www.w3.org/2000/svg', target.localName === 'symbol' ? 'svg' : 'g');
      for (const a of ['viewBox', 'preserveAspectRatio']) if (target.getAttribute(a)) g.setAttribute(a, target.getAttribute(a));
      for (const a of ['x', 'y', 'width', 'height', 'style', 'transform']) if (t.getAttribute(a)) g.setAttribute(a, t.getAttribute(a));
      if (target.localName === 'symbol') g.append(...[...target.childNodes].map((n) => n.cloneNode(true)));
      else g.append(target.cloneNode(true));
      t.replaceWith(g);
    });
    for (const id of new Set([...copy.outerHTML.matchAll(/url\((?:&quot;|["'])?#([^)"'&]+)/g)].map((m) => m[1])))
      if (!copy.querySelector(`#${CSS.escape(id)}`) && document.getElementById(id)) copy.prepend(document.getElementById(id).cloneNode(true));
    plainSvg.remove();
    return copy;
  };

  const pseudo = (el, which, parent) => {
    const cs = getComputedStyle(el, which), c = cs.content;
    if (c === 'none' || c === 'normal' || cs.display === 'none') return '';
    const s = readPseudo(el, which);
    const words = [...c.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('');
    const pic = /^url\("(.*?)"\)/.exec(c);
    if (/counter/.test(c)) notes.add('a CSS counter is not carried');
    const inner = pic ? `<img src="${url(pic[1])}" alt="">` : esc(words);
    return `<span${styleRef(difference(s, defaults('span'), parent))} aria-label="${which}">${inner}</span>`;
  };

  // The block whose text is being drawn, if its lines are followed: where its last letter stands, on which line, and for a
  // clamped one the last line shown and how far the words may go there before the dots.
  let flow = null;
  const range = document.createRange();
  const followed = (el) => [...el.childNodes].every((n) => {
    if (n.nodeType !== 1 || n.localName === 'br' || SKIP.has(n.localName)) return true;
    const cs = getComputedStyle(n);
    return !/^inline-|^contents$/.test(cs.display) && (cs.display !== 'inline' || (inline(n) && !n.shadowRoot && onlyText(n)));
  });
  const words = (node) => {
    if (!flow) return esc(node.data);
    const s = node.data, kept = !/^(collapse|)$/.test(getComputedStyle(node.parentElement).whiteSpaceCollapse);
    let out = '', from = 0, end = 0;   // `end`: after the last letter seen
    for (let i = 0; i < s.length && !flow.done; i++) {
      if (/\s/.test(s[i])) continue;
      range.setStart(node, i); range.setEnd(node, i + 1);
      const b = range.getBoundingClientRect(), mid = (b.top + b.bottom) / 2;
      if (!b.width) continue;
      const next = flow.right !== null && b.left < flow.right && mid - flow.mid > b.height / 3;
      if (next) flow.line++;
      if (flow.last && (flow.line > flow.last || (flow.line === flow.last && b.right > flow.edge))) { flow.done = true; return `${out}${esc(s.slice(from, end))}…`; }
      if (next && !flow.forced && !(kept && s.slice(end, i).includes('\n'))) { out += `${esc(s.slice(from, end))}<br>`; from = i; }
      Object.assign(flow, { mid, right: b.right, forced: false });
      end = i + 1;
    }
    return flow.done ? '' : out + esc(s.slice(from));
  };
  const draw = (node, parent, holder) => {
    if (node.nodeType === 3) return words(node);
    if (node.nodeType !== 1) return '';
    const el = node, name = el.localName;
    if (SKIP.has(name) || el === blank) return '';
    if (name === 'slot') return [...(el.assignedNodes({ flatten: true }).length ? el.assignedNodes({ flatten: true }) : el.childNodes)].map((n) => draw(n, parent, holder)).join('');
    if (name === 'br' || name === 'wbr') { if (flow && name === 'br') flow.forced = true; return flow?.done ? '' : `<${name}>`; }
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return '';
    if (flow && cs.display !== 'inline' && !/^(absolute|fixed)$/.test(cs.position)) flow.right = null;   // a block between two texts ends the line
    const kids = () => [...(el.shadowRoot || el).childNodes];
    if (cs.display === 'contents') return kids().map((n) => draw(n, parent, holder)).join('');
    if (el.matches(':modal') && holder !== 'top') { top.push(el); return ''; }
    if (el.matches(':popover-open') && holder !== 'top') { top.push(el); return ''; }

    const tag = name.includes('-') || ['body', 'dialog', 'details', 'summary', 'iframe', 'object', 'embed', 'video', 'canvas', 'picture', 'form', 'fieldset', 'legend'].includes(name) ? 'div' : name;
    const s = read(el), box = el.getBoundingClientRect();
    if (s['line-height'] === 'normal') s['line-height'] = lineHeight(cs);
    if (s.position === 'sticky') { s.position = 'relative'; s.top = s.right = s.bottom = s.left = 'auto'; }
    if (holder === 'top') Object.assign(s, { position: 'absolute', left: `${box.x}px`, top: `${box.y}px`, right: 'auto', bottom: 'auto', width: `${box.width}px`, height: `${box.height}px`, 'max-width': 'none', 'max-height': 'none', 'margin-top': '0px', 'margin-right': '0px', 'margin-bottom': '0px', 'margin-left': '0px' });
    if (holder === 'top') holder = '';
    if (el === document.body && s.height !== 'auto') s.height = `${box.height}px`;
    if (/conic-gradient/.test(s['background-image'])) { s['background-image'] = `url("${shot(el, 'background')}")`; s['background-size'] = '100% 100%'; }
    const base = (t) => (['input', 'select', 'textarea', 'button'].includes(t) ? { ...defaults(t, t === 'input' ? el.type : ''), ...PAINTED } : defaults(t));
    const open = (t, extra = '') => `<${t}${styleRef(difference(s, base(t), parent))}${label(el)}${extra}>`;
    const size = () => { s.width = `${box.width}px`; s.height = `${box.height}px`; if (s.display === 'inline') s.display = 'inline-block'; };

    if (name === 'svg') {
      const copy = drawSvg(el);
      size();
      for (const a of ['width', 'height', 'class', 'style']) copy.removeAttribute(a);
      copy.setAttribute('width', box.width); copy.setAttribute('height', box.height);
      copy.removeAttribute('aria-label');
      return box.width && box.height ? copy.outerHTML.replace(/^<svg/, `<svg${styleRef(difference(s, defaults('div'), parent))}${label(el)}`) : '';
    }
    if (name === 'img') {
      const src = el.currentSrc || el.src;
      if (!src) return '';
      size();
      const from = src.startsWith('data:') ? src : url(src);
      // Figma's import draws an SVG picture with its own proportions and square corners; as a background it is right
      if (/^data:image\/svg|\.svg([?#]|$)/i.test(src) && s['object-fit'] !== 'fill') {
        Object.assign(s, { 'background-image': `url("${from}")`, 'background-size': s['object-fit'] === 'none' ? 'auto' : s['object-fit'] === 'scale-down' ? 'contain' : s['object-fit'], 'background-position-x': s['object-position'].split(' ')[0], 'background-position-y': s['object-position'].split(' ')[1], 'background-repeat': 'no-repeat' });
        return `${open('div')}</div>`;
      }
      return open('img', ` src="${from}" alt="${esc(el.alt)}"`);
    }
    if (name === 'canvas') {
      size();
      let data; try { data = el.toDataURL(); } catch { data = shot(el, 'element'); }
      return open('img', ` src="${data}" alt=""`);
    }
    if (['video', 'iframe', 'object', 'embed'].includes(name)) { size(); return open('img', ` src="${shot(el, 'element')}" alt=""`); }
    if (name === 'input' || name === 'textarea' || name === 'select') {
      if (el.placeholder && !el.value) s.color = s['-webkit-text-fill-color'] = getComputedStyle(el, '::placeholder').color;
      const shown = name === 'select' ? el.selectedOptions[0]?.text : el.value || el.placeholder;
      const boxy = name === 'input' && ['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(el.type);
      if (name === 'textarea') return `${open(name)}${esc(shown)}</textarea>`;
      if (name === 'select') return `${open(name)}<option selected>${esc(shown || '')}</option></select>`;
      const value = el.type === 'password' ? '•'.repeat(el.value.length) : shown;
      return open(name, ` type="${boxy ? el.type : 'text'}"${boxy && el.type !== 'range' ? '' : ` value="${esc(value)}"`}${el.checked ? ' checked' : ''}`);
    }

    const said = el.textContent.trim();
    const cut = !said && /^polygon\(([^()]*)\)$/.exec(cs.clipPath);
    if (cut && cs.backgroundImage === 'none' && !el.children.length) {   // a cut-out shape comes back as its box: a vector instead
      const at = (v, whole) => (v.endsWith('%') ? parseFloat(v) * whole / 100 : parseFloat(v)), d = cut[1].replace(/^(nonzero|evenodd),/, '').split(',').map((pair) => { const [x, y] = pair.trim().split(/\s+/); return `${at(x, box.width)},${at(y, box.height)}`; }).join(' ');
      size(); s['clip-path'] = 'none'; s['background-color'] = 'rgba(0, 0, 0, 0)';
      return `<svg${styleRef(difference(s, defaults('div'), parent))}${label(el)} width="${box.width}" height="${box.height}" viewBox="0 0 ${box.width} ${box.height}"><polygon points="${d}" fill="${cs.backgroundColor}"/></svg>`;
    }
    if (!said && !/^(none|inset)/.test(cs.clipPath) && box.width && box.height) { size(); s['clip-path'] = 'none'; return open('img', ` src="${shot(el, 'element')}" alt=""`); }
    if (said && PRIVATE.test(said) && !el.children.length) { size(); return open('img', ` src="${shot(el, 'element')}" alt=""`); }
    const outer = flow, block = cs.display !== 'inline' && said && !el.shadowRoot;
    if (block) {
      const last = Number(cs.webkitLineClamp) || 0;
      flow = followed(el) ? { mid: 0, right: null, line: 1, forced: false } : null;
      if (last) { s.display = 'block'; s['-webkit-line-clamp'] = 'none'; }
      if (flow && last && el.scrollHeight > el.clientHeight + 1) {
        const pen = document.createElement('canvas').getContext('2d');
        pen.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        flow.last = last;
        s['overflow-x'] = s['overflow-y'] = 'visible';   // the words are cut already, and another font in Figma may be wider
        flow.edge = box.x + el.clientLeft + el.clientWidth - parseFloat(cs.paddingRight) - pen.measureText('…').width;
      }
    }
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) families.add(cs.fontFamily);
    if (VOID.has(tag)) return open(tag);
    const extra = ['colspan', 'rowspan', 'start', 'value'].filter((a) => el.hasAttribute(a)).map((a) => ` ${a}="${esc(el.getAttribute(a))}"`).join('');
    const drawn = `${open(tag, extra)}${pseudo(el, '::before', s)}${kids().map((n) => draw(n, s, holder)).join('')}${pseudo(el, '::after', s)}</${tag}>`;
    if (block) flow = outer;
    return drawn;
  };

  // A window-high cover (a modal, a sheet over a dimmed page) is a state of the window: the frame is then the window.
  const top = [];
  const covers = [...document.body.querySelectorAll('*')].some((el) => {
    const cs = getComputedStyle(el), b = el.getBoundingClientRect();
    return el.matches(':modal') || (cs.position === 'fixed' && cs.visibility !== 'hidden' && cs.opacity !== '0' && b.width >= innerWidth * 0.95 && b.height >= innerHeight * 0.95 && !/^rgba\(.*, 0\)$/.test(cs.backgroundColor));
  });
  const height = covers ? innerHeight : Math.max(document.documentElement.scrollHeight, innerHeight);
  const page = getComputedStyle(document.documentElement).backgroundColor, body = getComputedStyle(document.body).backgroundColor;
  let html = draw(document.body, root0, '');
  for (const el of top) {
    const back = getComputedStyle(el, '::backdrop');
    html += `<div style="position:absolute;inset:0;background:${back.backgroundColor}" aria-label="::backdrop"></div>${draw(el, root0, 'top')}`;
  }

  // The web fonts that drew something, once each.
  const faces = [], loaded = [...document.fonts].filter((f) => f.status === 'loaded');
  const bare = (v) => (v || '').replace(/["'\s]/g, '').toLowerCase();
  const walk = (list, href) => {
    for (const r of list) {
      if (r instanceof CSSFontFaceRule || r.constructor.name === 'CSSFontFaceRule') {
        const g = (p) => r.style.getPropertyValue(p);
        const used = loaded.some((f) => bare(f.family) === bare(g('font-family')) && bare(f.weight) === bare(g('font-weight') || 'normal') && bare(f.style) === bare(g('font-style') || 'normal')
          && (!g('unicode-range') || bare(f.unicodeRange) === bare(g('unicode-range'))));
        const files = [...g('src').matchAll(/url\((["']?)(.*?)\1\)/g)].map((m) => m[2]);
        if (used && files.length) {
          const at = files.find((f) => /woff2/.test(f)) || files[0];
          faces.push(`font-family:${g('font-family')};font-weight:${g('font-weight') || 'normal'};font-style:${g('font-style') || 'normal'};${g('unicode-range') ? `unicode-range:${g('unicode-range')};` : ''}src:url("${at.startsWith('data:') ? at : url(new URL(at, href || document.baseURI).href)}")`);
        }
      } else if (r.cssRules) walk(r.cssRules, href);
      else if (r.styleSheet) try { walk(r.styleSheet.cssRules, r.styleSheet.href); } catch { /* another origin */ }
    }
  };
  for (const sh of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    try { walk(sh.cssRules, sh.href); } catch {
      try { const css = new CSSStyleSheet(); css.replaceSync(await (await fetch(sh.href)).text()); walk(css.cssRules, sh.href); } catch { notes.add(`style sheet not readable: ${sh.href}`); }
    }
  }
  // Each font list in use whose first font did not come from the page's files: [font, 'installed'] when this computer has it,
  // else [font, the one that was drawn]. A font that is not there leaves a text as wide as without its name.
  const GENERIC = /^(serif|sans-serif|monospace|system-ui|ui-.*|-apple-system|BlinkMacSystemFont)$/, fonts = [], pen = document.createElement('canvas').getContext('2d');
  const wide = (list) => { pen.font = `40px ${list}`; return pen.measureText('가나다 mil WAQ 0123').width; };
  const embedded = faces.map((f) => bare(/font-family:([^;]*)/.exec(f)[1]));
  const state = (f) => (embedded.includes(bare(f)) ? 'page' : ['serif', 'monospace'].some((g) => wide(`${f}, ${g}`) !== wide(g)) ? 'installed' : '');
  for (const list of families) {
    const names = list.split(',').map((f) => f.trim()), first = names[0], how = GENERIC.test(first) ? 'page' : state(first);
    if (how !== 'page' && !fonts.some((f) => f[0] === first.replace(/"/g, ''))) fonts.push([first, how || names.find((f) => GENERIC.test(f) || state(f)) || 'the browser’s own font'].map((f) => f.replace(/"/g, '')));
  }
  const failed = [...document.fonts].filter((f) => f.status === 'error').map((f) => `${f.family.replace(/"/g, '')} ${f.weight}`);
  for (const f of new Set(failed)) notes.add(`font file not loaded: ${f}`);
  const over = document.documentElement.scrollWidth - innerWidth;
  if (over > 1) notes.add(`wider than its window by ${over} px, and cut there: was it made for another --width?`);
  blank.remove();
  for (let i = 0; i < urls.length; i++) if (urls[i].startsWith('blob:')) {
    const b = await (await fetch(urls[i])).blob();
    urls[i] = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
  }
  const paint = /, 0\)$|^transparent$/.test(page) ? (/, 0\)$/.test(body) ? '#fff' : body) : page;
  return { html, styles, urls, faces, shots, fonts, height, paint, notes: [...notes] };
}
