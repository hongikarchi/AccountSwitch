// Figma to HTML, document path: the page's script (rules.md section 4). It fits each fixed stage to the window, shows
// the page the address names, and adds the options the build turned on in <body data-fth='...'>: arrow keys and a
// swipe between pages, wheel and pinch zoom, letter spacing per font family.
// It adds no click area: links and buttons are the page's own elements at their Figma boxes.
(function () {
  var B = document.body, O = {};
  try { O = JSON.parse(B.getAttribute('data-fth') || '{}'); } catch (e) { O = {}; }
  var P = [].slice.call(document.querySelectorAll('main.fth-page'));
  if (!P.length) return;
  var Z = null;   // the zoom of the page shown: {s, x, y}, x and y in window px, or null at 1x
  function stage(p) { return p.querySelector('.fth-stage'); }
  function shown() { for (var i = 0; i < P.length; i++) if (!P[i].hidden) return i; return 0; }

  function fit() {
    P.forEach(function (p, i) {
      var st = stage(p); if (!st) return;
      var w = st.offsetWidth, h = st.offsetHeight; if (!w || !h) return;
      var k = Math.min(innerWidth / w, innerHeight / h), x = (innerWidth - w * k) / 2, y = (innerHeight - h * k) / 2;
      st._fit = { k: k, x: x, y: y, w: w, h: h };
      var z = i === shown() ? Z : null;
      if (z) {   // zoomed: the stage keeps covering the place it has at 1x
        z.x = Math.min(0, Math.max(w * k * (1 - z.s), z.x)); z.y = Math.min(0, Math.max(h * k * (1 - z.s), z.y));
        st.style.transform = 'translate(' + (x + z.x) + 'px,' + (y + z.y) + 'px) scale(' + (k * z.s) + ')';
      } else st.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + k + ')';
      st.classList.toggle('fth-zoomed', !!z);
    });
  }

  // --- which page shows: the one whose id, or whose element's id, is the address's hash
  function show(push) {
    var id = decodeURIComponent((location.hash || '').slice(1)), t = id && document.getElementById(id);
    var page = t && t.closest('main.fth-page') || P[0];
    Z = null;
    P.forEach(function (p) { p.hidden = p !== page; });
    page.querySelectorAll('img[loading="lazy"]').forEach(function (im) { im.loading = 'eager'; });
    fit();
  }
  function go(d) {
    var i = shown() + d;
    if (i >= 0 && i < P.length) { location.hash = '#' + P[i].id; return; }
    var a = d > 0 ? O.next : O.prev;   // one file per page: the neighbour's file
    if (a) location.href = a;
  }
  addEventListener('hashchange', show);
  addEventListener('resize', fit);
  document.addEventListener('click', function (e) {   // a button that leads somewhere (its prototype connection)
    var b = e.target.closest && e.target.closest('button[data-target]');
    if (b && !Z) location.href = b.getAttribute('data-target');
  });

  if (O.keys) {
    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      var t = e.target, tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      var k = e.key;
      if (k === 'ArrowRight' || k === 'PageDown') go(1);
      else if (k === 'ArrowLeft' || k === 'PageUp') go(-1);
      else if (k === 'Home') location.hash = '#' + P[0].id;
      else if (k === 'End') location.hash = '#' + P[P.length - 1].id;
      else return;
      e.preventDefault();
    });
    var sx = null;
    document.addEventListener('touchstart', function (e) { sx = e.touches.length === 1 && !Z ? e.touches[0].clientX : null; }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (sx === null || Z) return;
      var dx = e.changedTouches[0].clientX - sx; sx = null;
      if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  if (O.zoom) {   // wheel, Ctrl + wheel or a pinch zooms 1x to 8x about the pointer; a drag pans; double click or Escape resets
    B.classList.add('fth-zoom');
    var MAX = 8;
    function cur() { return stage(P[shown()]); }
    function zoomAt(cx, cy, f) {
      var st = cur(), a = st && st._fit; if (!a) return;
      var z = Z || { s: 1, x: 0, y: 0 }, s = Math.min(MAX, Math.max(1, z.s * f));
      var px = cx - a.x, py = cy - a.y;   // the pointer, from the 1x stage's corner
      z.x = px - (px - z.x) * (s / z.s); z.y = py - (py - z.y) * (s / z.s); z.s = s;
      Z = s <= 1.001 ? null : z; fit();
    }
    function pan(dx, dy) { if (!Z) return; Z.x += dx; Z.y += dy; fit(); }
    addEventListener('wheel', function (e) {
      if (!cur()) return;
      e.preventDefault();
      var d = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      zoomAt(e.clientX, e.clientY, Math.exp(-d * (e.ctrlKey ? 0.01 : 0.0015)));
    }, { passive: false });
    var drag = null, moved = false;
    addEventListener('pointerdown', function (e) {
      if (!Z || e.pointerType === 'touch' || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY }; moved = false; e.preventDefault();
    }, true);
    addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 2) moved = true;
      pan(e.clientX - drag.x, e.clientY - drag.y); drag.x = e.clientX; drag.y = e.clientY;
    }, true);
    addEventListener('pointerup', function () { drag = null; }, true);
    addEventListener('click', function (e) { if (Z && moved) { e.stopPropagation(); e.preventDefault(); } moved = false; }, true);
    addEventListener('dblclick', function (e) { if (Z) { e.stopPropagation(); e.preventDefault(); Z = null; fit(); } }, true);
    addEventListener('keydown', function (e) { if (e.key === 'Escape' && Z) { Z = null; fit(); } }, true);
    var T = null, tap = 0;
    function mid(e) {
      var a = e.touches[0], b = e.touches[1];
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    }
    addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) { var m = mid(e); T = { d: m.d, x: m.x, y: m.y, n: 2, moved: true }; }
      else if (e.touches.length === 1 && Z) T = { x: e.touches[0].clientX, y: e.touches[0].clientY, n: 1, moved: false };
    }, { capture: true, passive: true });
    addEventListener('touchmove', function (e) {
      if (!T) return;
      e.preventDefault();
      if (e.touches.length === 2) {
        var m = mid(e);
        if (T.n === 2) { zoomAt(m.x, m.y, m.d / T.d); pan(m.x - T.x, m.y - T.y); }
        T.d = m.d; T.x = m.x; T.y = m.y; T.n = 2; T.moved = true;
      } else if (e.touches.length === 1) {
        var t = e.touches[0];
        if (T.n === 1) { if (Math.abs(t.clientX - T.x) + Math.abs(t.clientY - T.y) > 3) T.moved = true; pan(t.clientX - T.x, t.clientY - T.y); }
        T.x = t.clientX; T.y = t.clientY; T.n = 1;
      }
    }, { capture: true, passive: false });
    addEventListener('touchend', function (e) {
      if (!T || e.touches.length) return;
      var now = Date.now();
      if (!T.moved) { if (now - tap < 320) { Z = null; fit(); } tap = now; }
      T = null;
    }, { capture: true, passive: true });
  }

  if (O.track) {   // a browser may set a family wider than Figma does; the build names the correction in em per family
    (document.fonts && document.fonts.ready || Promise.resolve()).then(function () {
      document.querySelectorAll('.fth-stage p,.fth-stage span,.fth-stage div,.fth-stage a,.fth-stage h1,.fth-stage h2,.fth-stage h3,.fth-stage li').forEach(function (el) {
        var own = false;
        for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.nodeValue.trim()) { own = true; break; }
        if (!own) return;
        var cs = getComputedStyle(el), fam = cs.fontFamily, size = parseFloat(cs.fontSize);
        for (var name in O.track) if (fam.indexOf(name) >= 0 && size) {
          el.style.letterSpacing = ((parseFloat(cs.letterSpacing) || 0) + O.track[name] * size) + 'px'; break;
        }
      });
    });
  }
  show();
})();
