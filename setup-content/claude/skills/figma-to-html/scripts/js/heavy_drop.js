// Figma to HTML, document path: delete the temporary copies made by heavy_copy.js and say what is left at the page's
// top level, so a run can confirm that no copy stayed behind. It removes only frames whose name starts with
// "__fth_read_copy__". `figma_to_html.py figma-js --heavy-drop` writes this text with the page in place of __CFG__.
const C = __CFG__;
const page = figma.root.children.find(p => p.name === C.page);
if (!page) return { error: 'no page named ' + C.page };
await figma.setCurrentPageAsync(page);
const gone = [];
for (const n of page.children.slice()) if (n.name.indexOf('__fth_read_copy__') === 0) { gone.push(n.id); n.remove(); }
const left = page.children.filter(n => n.name.indexOf('__fth_read_copy__') === 0).length;
return { removed: gone, copiesLeft: left, topLevel: page.children.length };
