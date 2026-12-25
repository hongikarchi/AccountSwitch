// Runs in a frozen screen (screens_to_figma.py, `freeze`): what the browser made of every element and text, so that whoever
// draws the screen needs no layout of its own. Returns [[box, lines], ...] by the elements' numbers in `data-box`, in CSS
// pixels from the screen's corner:
//   box    [x, y, width, height]
//   lines  [[child, from, to, x, y, width, height], ...]: the characters `from`..`to` of the element's child number `child`
//          (0 in a form control: its value) stand on one line there
async () => {
  await document.fonts.ready;
  const screen = document.querySelector('.screen'), zero = screen.getBoundingClientRect(), range = document.createRange();
  const R = (v) => Math.round(v * 100) / 100, out = [];
  const linesOf = (node, child) => {
    range.selectNodeContents(node);
    const whole = [...range.getClientRects()].filter((r) => r.width), from = /^\s*/.exec(node.data)[0].length, to = node.data.trimEnd().length;
    if (!whole.length || to <= from) return [];
    if (whole.length === 1) return [[child, from, to, whole[0].x, whole[0].y, whole[0].width, whole[0].height]];
    const rows = [];
    for (let i = from; i < to; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect(), row = rows[rows.length - 1];
      if (!r.width) continue;
      if (row && Math.abs(r.y - row[4]) < r.height / 2) { row[2] = i + 1; row[5] = r.right - row[3]; } else rows.push([child, i, i + 1, r.x, r.y, r.width, r.height]);
    }
    return rows;
  };
  const inControl = (el, box) => {   // its text is out of reach: the same text in a plain box of the same style
    const twin = document.createElement('div'), words = el.localName === 'select' ? el.selectedOptions[0]?.text : ['checkbox', 'radio', 'range', 'color'].includes(el.type) ? '' : el.value;
    if (!words) return [];
    twin.className = el.className;
    twin.textContent = words;
    twin.style.cssText = `position:absolute;left:0;top:0;margin:0;display:block;box-sizing:border-box;width:${box.width}px;height:auto;min-height:0;white-space:${el.localName === 'textarea' ? 'pre-wrap' : 'pre'}`;
    screen.append(twin);
    const own = twin.getBoundingClientRect(), rows = linesOf(twin.firstChild, 0), down = el.localName === 'textarea' ? box.y - own.y : box.y + box.height / 2 - (own.y + own.height / 2);
    twin.remove();
    return rows.map(([a, b, c, x, y, w, h]) => [a, b, c, x + box.x - own.x, y + down, w, h]);
  };
  for (const el of screen.querySelectorAll('[data-box]')) {
    const box = el.getBoundingClientRect();
    const lines = ['input', 'textarea', 'select'].includes(el.localName) ? inControl(el, box) : el.localName === 'svg' ? [] : [...el.childNodes].flatMap((n, i) => (n.nodeType === 3 ? linesOf(n, i) : []));
    out[el.getAttribute('data-box')] = [[box.x - zero.x, box.y - zero.y, box.width, box.height].map(R), lines.map(([a, b, c, x, y, w, h]) => [a, b, c, ...[x - zero.x, y - zero.y, w, h].map(R)])];
  }
  return out;
}
