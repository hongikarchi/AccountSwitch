// Measures three things on an open page that eyes miss: text too faint for its background, text something
// lies over, and boxes that push their neighbours when the pointer or the keyboard is on them.
//
// The file is one function. Run it inside the page with the browser's own "evaluate", as
// `(<this file's text>)({ skip: '.bad-example' })`, at each width. It downloads nothing and sends nothing,
// changes the page only while it runs (a style element and marks, both taken out again), and returns plain
// data. `skip` is a CSS selector: what is shown on purpose (SKILL.md, "A page of samples").
(options = {}) => {
  const { skip = '', places = 5, limit = 600 } = options;
  const MARK = 'data-measure-on';
  const round = (n) => Math.round(n * 10) / 10;
  const skipped = (el) => skip !== '' && el.closest(skip) !== null;

  // --- Colours, as the browser paints them
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  /** Any CSS colour as [r, g, b, alpha], 0 to 255 and 0 to 1. */
  const rgba = (text) => {
    if (!seen.has(text)) {
      const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(text);
      if (plain) seen.set(text, [+plain[1], +plain[2], +plain[3], +(plain[4] ?? 1)]);
      else {
        pen.clearRect(0, 0, 1, 1);
        pen.fillStyle = text;
        pen.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
        seen.set(text, [r, g, b, a / 255]);
      }
    }
    return seen.get(text);
  };
  const mix = (under, over, alpha) => under.map((c, i) => c + (over[i] - c) * alpha);
  const over = (colour, under) => mix(under, colour.slice(0, 3), colour[3]);
  /** WCAG 2 relative luminance and contrast ratio. */
  const light = (colour) => {
    const [r, g, b] = colour
      .map((c) => c / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };
  const hex = (c) => '#' + c.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');

  // --- Elements
  const nameOf = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const names = [...el.classList].slice(0, 3).map((c) => `.${c}`).join('');
    const own = el.tagName.toLowerCase() + id + names;
    return id || !el.parentElement || el.parentElement === document.body ? own : `${nameOf(el.parentElement).split(' > ').slice(-2).join(' > ')} > ${own}`;
  };
  const place = (el, box = el.getBoundingClientRect()) => ({
    at: nameOf(el),
    // Where it is on the whole page, for the red box of the report.
    box: [box.left + scrollX, box.top + scrollY, box.width, box.height].map(Math.round),
  });
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const ancestors = (el) => {
    const out = [];
    for (let at = el; at; at = at.parentElement) out.unshift(at);
    return out;
  };
  /** Nothing but a plain colour can be worked out; a picture, a gradient or a filter needs eyes. */
  const needsEyes = (style) =>
    style.backgroundImage !== 'none' ||
    style.filter !== 'none' ||
    style.backdropFilter !== 'none' ||
    style.mixBlendMode !== 'normal';
  const isPaint = (el) => {
    const style = getComputedStyle(el);
    return (
      /^(IMG|VIDEO|CANVAS|IFRAME|svg)$/i.test(el.tagName) ||
      style.backgroundImage !== 'none' ||
      rgba(style.backgroundColor)[3] > 0.5
    );
  };
  /** The part of a box that no ancestor clips. */
  const visiblePart = (el, box) => {
    let [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom];
    for (const at of ancestors(el).slice(1)) {
      const style = getComputedStyle(at);
      if (at === document.body || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
      const clip = at.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    return { left, top, right, bottom };
  };

  // --- Contrast
  /** The text's colour and its background as painted, through every see-through layer above the page. */
  const painted = (chain, colour) => {
    const paint = (i, under) => {
      const style = getComputedStyle(chain[i]);
      const background = over(rgba(style.backgroundColor), under);
      const inner =
        i === chain.length - 1
          ? { background, text: over(colour, background) }
          : paint(i + 1, background);
      const opacity = +style.opacity;
      return {
        background: mix(under, inner.background, opacity),
        text: mix(under, inner.text, opacity),
      };
    };
    return paint(0, [255, 255, 255]);
  };
  const groups = new Map();
  const byEye = new Map();
  const note = (map, key, entry, where) => {
    const found = map.get(key) ?? { ...entry, count: 0, places: [] };
    found.count += 1;
    if (found.places.length < places) found.places.push(where);
    map.set(key, found);
  };
  const contrast = (el, colour, text, where, behind) => {
    const chain = ancestors(el);
    const styles = chain.map((at) => getComputedStyle(at));
    const last = styles.at(-1);
    // Behind it, up to the first solid layer of its own, lies something that is not around it.
    if (behind || styles.some(needsEyes)) {
      const why = behind ? 'lies on another element' : 'a picture, gradient, filter or blend';
      note(byEye, `${why} ${chain.at(-1).tagName} ${chain.at(-1).className}`, { why }, { ...where, text });
      return;
    }
    const { background, text: ink } = painted(chain, colour);
    const size = parseFloat(last.fontSize);
    const large = size >= 24 || (size >= 18.66 && +last.fontWeight >= 700);
    const needed = large ? 3 : 4.5;
    const found = ratio(ink, background);
    if (found >= needed) return;
    const entry = {
      ratio: Math.floor(found * 100) / 100,
      needed,
      text: hex(ink),
      background: hex(background),
    };
    if (el.closest(':disabled, [aria-disabled="true"]')) entry.disabled = true;
    note(groups, JSON.stringify(entry), entry, { ...where, words: text });
  };

  // --- Text: each element that holds words of its own
  const covered = [];
  const readText = (el) => {
    const isField = /^(INPUT|TEXTAREA)$/.test(el.tagName);
    let words = '';
    let colour = getComputedStyle(el).color;
    const boxes = [];
    if (isField) {
      if (/^(checkbox|radio|range|color|file|hidden|image)$/.test(el.type)) return;
      words = el.value || el.placeholder;
      const hint = el.value ? null : getComputedStyle(el, '::placeholder');
      if (hint) {
        const [r, g, b, a] = rgba(hint.color);
        colour = `rgba(${r}, ${g}, ${b}, ${a * +hint.opacity})`;
      }
      boxes.push(el.getBoundingClientRect());
    } else {
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
        words += node.data;
        const range = document.createRange();
        range.selectNodeContents(node);
        boxes.push(...range.getClientRects());
      }
    }
    words = words.trim().replace(/\s+/g, ' ').slice(0, 60);
    const solid = boxes.filter((b) => b.width > 2 && b.height > 2);
    if (!words || !solid.length) return;

    const own = (other) => other === el || el.contains(other);
    let tested = 0;
    let hidden = 0;
    let cover = null;
    let behind = false;
    for (const box of solid.slice(0, 4)) {
      const part = visiblePart(el, box);
      if (part.right - part.left < 2 || part.bottom - part.top < 2) continue;
      for (const at of [0.1, 0.5, 0.9]) {
        const x = part.left + (part.right - part.left) * at;
        const y = (part.top + part.bottom) / 2;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const stack = document.elementsFromPoint(x, y);
        const mine = stack.findIndex(own);
        if (mine < 0) continue;
        tested += 1;
        const above = stack.slice(0, mine).find((other) => !other.contains(el) && shown(other) && isPaint(other));
        if (above) {
          hidden += 1;
          cover ??= above;
        }
        for (const other of stack.slice(mine + 1)) {
          if (own(other)) continue;
          if (!other.contains(el)) {
            if (isPaint(other)) behind = true;
          } else if (rgba(getComputedStyle(other).backgroundColor)[3] === 1) break;
          if (behind) break;
        }
      }
    }
    if (!tested) return; // clipped away, or off the page
    if (cover) {
      const bar = ancestors(cover).find((at) => /^(fixed|sticky)$/.test(getComputedStyle(at).position));
      const box = bar?.getBoundingClientRect();
      const dialog = box && box.width * box.height > innerWidth * innerHeight * 0.5;
      // Under an open dialog everything is covered, and that is what a dialog does.
      if (!dialog && !skipped(cover))
        covered.push({ ...place(el, solid[0]), words, by: nameOf(cover), part: `${hidden}/${tested}` });
      return;
    }
    contrast(el, rgba(colour), words, place(el, solid[0]), behind);
  };

  // --- Boxes that move others
  const STATES = { hover: /(?<!\\):hover\b/g, focus: /(?<!\\):focus(?:-visible|-within)?\b/g };
  /** The page's own rules for a state, copied so that a mark on the element turns them on. */
  const stateRules = () => {
    const hosts = { hover: new Set(), focus: new Set() };
    let unread = 0;
    const copy = (rules, parent) => {
      let out = '';
      for (const rule of rules) {
        if (rule.styleSheet) out += sheet(rule.styleSheet);
        else if (rule instanceof CSSStyleRule) {
          const own = rule.selectorText;
          const selector = !parent
            ? own
            : own.includes('&')
              ? own.replaceAll('&', `:is(${parent})`)
              : `:is(${parent}) ${own}`;
          let marked = selector;
          for (const [state, pattern] of Object.entries(STATES)) {
            if (!selector.match(pattern)) continue;
            hosts[state].add(selector.replace(pattern, ''));
            marked = marked.replace(pattern, `[${MARK}~="${state}"]`);
          }
          if (marked !== selector && rule.style.length) out += `${marked} { ${rule.style.cssText} }\n`;
          if (rule.cssRules?.length) out += copy(rule.cssRules, selector);
        } else if (rule.cssRules?.length && !/^@(-webkit-)?keyframes/.test(rule.cssText)) {
          const inner = copy(rule.cssRules, parent);
          const head = rule.cssText.slice(0, rule.cssText.indexOf('{'));
          // `(hover: hover)` is asked of the device, and a page opened without a mouse says no.
          if (inner) out += `${head.replace(/\((?:any-)?(?:hover\s*:\s*hover|pointer\s*:\s*fine)\)/g, '(min-width: 0)')} { ${inner} }\n`;
        }
      }
      return out;
    };
    const sheet = (one) => {
      try {
        return one.disabled ? '' : copy(one.cssRules);
      } catch {
        unread += 1; // from another site, which the browser does not let a page read
        return '';
      }
    };
    const css = [...document.styleSheets, ...document.adoptedStyleSheets].map(sheet).join('');
    return { css, hosts, unread };
  };
  const boxesOf = (list) => list.map((el) => el.getBoundingClientRect());
  const moved = (a, b) =>
    Math.max(
      Math.abs(a.left - b.left),
      Math.abs(a.top - b.top),
      Math.abs(a.right - b.right),
      Math.abs(a.bottom - b.bottom),
    );
  const shifts = new Map();
  const pushes = (el, state) => {
    const around = [];
    for (let at = el, up = 0; at.parentElement && at !== document.body && up < 3; at = at.parentElement, up += 1)
      for (const side of [at.previousElementSibling, at.nextElementSibling])
        if (side && !side.contains(el) && shown(side)) around.push(side);
    if (!around.length) return;
    const all = [el, ...around];
    const before = boxesOf(all);
    const chain = ancestors(el);
    for (const at of chain) at.setAttribute(MARK, state);
    const after = boxesOf(all);
    for (const at of chain) at.removeAttribute(MARK);
    const by = around.map((_, i) => moved(before[i + 1], after[i + 1]));
    const most = Math.max(...by);
    if (most < 0.5) return;
    const entry = { state, from: before[0], to: after[0] };
    const size = (box) => `${round(box.width)} x ${round(box.height)}`;
    note(
      shifts,
      `${state} ${el.tagName} ${el.className} ${round(most)}`,
      {
        state,
        size: `${size(entry.from)} to ${size(entry.to)}`,
        pushes: nameOf(around[by.indexOf(most)]),
        by: round(most),
      },
      place(el),
    );
  };

  // --- The run
  const [x, y] = [scrollX, scrollY];
  const quiet = document.createElement('style');
  const { css, hosts, unread } = stateRules();
  quiet.textContent = `*, *::before, *::after { transition: none !important; animation: none !important;
    pointer-events: auto !important; scroll-behavior: auto !important; }\n${css}`;
  document.head.append(quiet);
  let left = 0;
  try {
    const all = [...document.body.querySelectorAll('*')].filter(
      (el) => !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(el.tagName) && !el.closest('svg'),
    );
    for (const el of all) {
      const hasWords =
        /^(INPUT|TEXTAREA)$/.test(el.tagName) ||
        [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
      if (!hasWords || skipped(el) || !shown(el)) continue;
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      readText(el);
    }
    scrollTo(x, y);
    const CONTROLS = 'a[href], button, input, select, textarea, summary, [role="button"], [tabindex]';
    for (const state of Object.keys(STATES)) {
      const selectors = [...hosts[state]];
      const targets = all.filter((el) => {
        if (skipped(el) || !shown(el)) return false;
        if (state === 'focus' && !el.matches(CONTROLS)) return false;
        return state === 'focus'
          ? selectors.length > 0
          : selectors.some((selector) => {
              try {
                return el.matches(selector.replace(/::[\w-]+(\([^)]*\))?/g, ''));
              } catch {
                return false;
              }
            });
      });
      left += Math.max(0, targets.length - limit);
      for (const el of targets.slice(0, limit)) pushes(el, state);
    }
  } finally {
    quiet.remove();
    scrollTo(x, y);
  }
  const most = (map) => [...map.values()].sort((a, b) => b.count - a.count);
  return {
    width: innerWidth,
    contrast: most(groups),
    covered,
    shifts: most(shifts),
    // Not measured: look at these.
    by_eye: most(byEye),
    ...(unread && { stylesheets_not_readable: unread }),
    ...(left && { controls_not_tried: left }),
  };
}
