// Turn one logo SVG into a desktop program's icon set: the Windows app icon (.ico), the macOS app
// icon (.icns), tray icons for light and dark taskbars, the macOS menu bar template, and plain PNGs.
// Rasterizing is done by resvg (@resvg/resvg-js, prebuilt for Windows and macOS), pinned below and
// fetched with npm into a per-user cache on the first run; PNG, ICO and ICNS are written here with
// Node alone. Usage: node app-icons.mjs <logo.svg> --out <folder> [--tray <mono.svg>]
// [--mac-padding <0-200>]. Run with --help for the list of files.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

/** The one pin of the rasterizer. */
export const RESVG_VERSION = '2.6.2';

/** Windows scale factors 100 % to 250 % of 16 and 32 px, Explorer's 48 and 64, and the 256 tile. */
export const APP_ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
/** The notification area at 100 %, 125 %, 150 % and 200 %. */
export const TRAY_ICON_SIZES = [16, 20, 24, 32];
export const PNG_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024];
/** The macOS menu bar is 22 pt high and its icons 18 pt; @2x for Retina. */
export const MENUBAR_SIZES = [18, 36];
/** ICNS entries: type, pixel size. All hold PNG. */
export const ICNS_TYPES = [
  ['icp4', 16],
  ['icp5', 32],
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic08', 256],
  ['ic14', 512],
  ['ic09', 512],
  ['ic10', 1024],
];
/** Apple's icon grid: the shape takes 824 of 1024 px, so it matches other apps in the Dock. */
export const DEFAULT_MAC_PADDING = 100;

const SKILL_DIR = fileURLToPath(new URL('..', import.meta.url));

// --- Encoders (the same formats as AccountSwitch's scripts/build-icons.mjs)

function pngChunk(type, data) {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, checksum]);
}

/** Encode straight-alpha RGBA bytes as an 8-bit RGBA PNG. */
export function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bits per channel.
  header[9] = 6; // RGBA.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++)
    rgba.copy(raw, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A 32-bit ICO bitmap: BGRA rows from the bottom, then a 1-bit mask of the clear pixels. */
function encodeDib(size, rgba) {
  const maskStride = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // Color rows plus mask rows, by the format's definition.
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4 + maskStride * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(maskStride * size);
  for (let row = 0; row < size; row++) {
    const flipped = size - 1 - row;
    for (let column = 0; column < size; column++) {
      const from = (row * size + column) * 4;
      const to = (flipped * size + column) * 4;
      pixels[to] = rgba[from + 2];
      pixels[to + 1] = rgba[from + 1];
      pixels[to + 2] = rgba[from];
      pixels[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) mask[flipped * maskStride + (column >> 3)] |= 0x80 >> (column & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

/**
 * Write an ICO from frames `{ size, rgba }`. Below 256 px frames are bitmaps, which every Windows
 * component reads; the 256 px frame is a PNG, which keeps the file small.
 */
export function encodeIco(frames) {
  const directory = Buffer.alloc(6 + frames.length * 16);
  directory.writeUInt16LE(1, 2); // Type: icon.
  directory.writeUInt16LE(frames.length, 4);
  const images = frames.map(({ size, rgba }) =>
    size >= 256 ? encodePng(size, size, rgba) : encodeDib(size, rgba),
  );
  let offset = directory.length;
  frames.forEach(({ size }, index) => {
    const entry = 6 + index * 16;
    directory[entry] = size >= 256 ? 0 : size; // 0 means 256.
    directory[entry + 1] = size >= 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(images[index].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += images[index].length;
  });
  return Buffer.concat([directory, ...images]);
}

/** Write an ICNS from entries `{ type, png }`: a header, then each entry's type, length and data. */
export function encodeIcns(entries) {
  const parts = entries.map(({ type, png }) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'latin1');
  header.writeUInt32BE(8 + parts.reduce((sum, part) => sum + part.length, 0), 4);
  return Buffer.concat([header, ...parts]);
}

// --- Drawing

/**
 * Rasterize an SVG onto a transparent square of `size` px, `padding` px clear on every side, rounded
 * to whole pixels: resvg ignores a `fitTo` that is not whole and draws at the SVG's own size. The
 * longer side of the drawing fills the rest and the shorter is centered. Returns straight-alpha RGBA.
 */
export function draw(Resvg, svg, size, padding = 0) {
  const inner = Math.max(1, size - Math.round(padding) * 2);
  // Reading the PC's fonts takes about a third of a second, so only an SVG with text pays for it.
  const font = { loadSystemFonts: /<text[\s>]/.test(svg) };
  const probe = new Resvg(svg, { font });
  const mode = probe.width >= probe.height ? 'width' : 'height';
  const image = new Resvg(svg, { fitTo: { mode, value: inner }, font }).render();
  const { width, height, pixels } = image;
  const rgba = Buffer.alloc(size * size * 4);
  const left = Math.floor((size - width) / 2);
  const top = Math.floor((size - height) / 2);
  for (let row = 0; row < height; row++) {
    const y = top + row;
    if (y < 0 || y >= size) continue;
    for (let column = 0; column < width; column++) {
      const x = left + column;
      if (x < 0 || x >= size) continue;
      const from = (row * width + column) * 4;
      const to = (y * size + x) * 4;
      const alpha = pixels[from + 3];
      if (alpha === 0) continue;
      // resvg gives premultiplied color; PNG, ICO and ICNS want it straight.
      for (let channel = 0; channel < 3; channel++)
        rgba[to + channel] = Math.min(255, Math.round((pixels[from + channel] * 255) / alpha));
      rgba[to + 3] = alpha;
    }
  }
  return rgba;
}

/** Keep only the coverage of a drawing and fill it with one color: the monochrome tray icons. */
export function monochrome(rgba, [red, green, blue]) {
  const out = Buffer.alloc(rgba.length);
  for (let offset = 0; offset < rgba.length; offset += 4) {
    if (rgba[offset + 3] === 0) continue;
    out[offset] = red;
    out[offset + 1] = green;
    out[offset + 2] = blue;
    out[offset + 3] = rgba[offset + 3];
  }
  return out;
}

const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

/**
 * Every file of the set, by path relative to the output folder. `logo` and `tray` are SVG text;
 * the tray icons are the coverage of `tray`, or of `logo` when no tray SVG is given.
 */
export function buildIconSet(Resvg, { logo, tray = logo, macPadding = DEFAULT_MAC_PADDING }) {
  const full = new Map();
  const plain = (size) => {
    if (!full.has(size)) full.set(size, draw(Resvg, logo, size));
    return full.get(size);
  };
  const mac = (size) => draw(Resvg, logo, size, (macPadding * size) / 1024);
  const ink = new Map();
  const mask = (size) => {
    if (!ink.has(size)) ink.set(size, draw(Resvg, tray, size));
    return ink.get(size);
  };
  const png = (size, rgba) => encodePng(size, size, rgba);
  const files = {};

  files['windows/app.ico'] = encodeIco(APP_ICON_SIZES.map((size) => ({ size, rgba: plain(size) })));
  for (const [name, color] of [
    ['light', BLACK],
    ['dark', WHITE],
  ]) {
    const frames = TRAY_ICON_SIZES.map((size) => ({ size, rgba: monochrome(mask(size), color) }));
    files[`windows/tray-${name}.ico`] = encodeIco(frames);
    for (const { size, rgba } of frames) files[`png/tray-${name}-${size}.png`] = png(size, rgba);
  }

  const macPngs = new Map();
  const macPng = (size) => {
    if (!macPngs.has(size)) macPngs.set(size, png(size, mac(size)));
    return macPngs.get(size);
  };
  files['mac/app.icns'] = encodeIcns(
    ICNS_TYPES.map(([type, size]) => ({ type, png: macPng(size) })),
  );
  files['mac/app-1024.png'] = macPng(1024);
  const [menubar, menubar2x] = MENUBAR_SIZES;
  files['mac/menubarTemplate.png'] = png(menubar, monochrome(mask(menubar), BLACK));
  files['mac/menubarTemplate@2x.png'] = png(menubar2x, monochrome(mask(menubar2x), BLACK));

  for (const size of PNG_SIZES) files[`png/icon-${size}.png`] = png(size, plain(size));
  return files;
}

// --- The rasterizer: the pinned package, from wherever it already is, else fetched into the cache

export function cacheDir(env = process.env, platform = process.platform) {
  if (env.APP_ICONS_CACHE) return resolve(env.APP_ICONS_CACHE);
  const base =
    platform === 'win32'
      ? (env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'))
      : platform === 'darwin'
        ? join(homedir(), 'Library', 'Caches')
        : (env.XDG_CACHE_HOME ?? join(homedir(), '.cache'));
  return join(base, 'app-icons', `resvg-js-${RESVG_VERSION}`);
}

function tryLoad(from) {
  try {
    const require = createRequire(from);
    const version = require('@resvg/resvg-js/package.json').version;
    if (version !== RESVG_VERSION) return null;
    return require('@resvg/resvg-js').Resvg;
  } catch {
    return null;
  }
}

/** The Resvg class of the pinned version. Fetches it with npm on the first run (network once). */
export function loadResvg(log = (line) => process.stderr.write(line + '\n')) {
  const found = tryLoad(import.meta.url);
  if (found) return found;
  const dir = cacheDir();
  const anchor = join(dir, 'package.json');
  const cached = existsSync(anchor) && tryLoad(anchor);
  if (cached) return cached;
  log(`app-icons: first run, fetching @resvg/resvg-js ${RESVG_VERSION} into ${dir}`);
  mkdirSync(dir, { recursive: true });
  // A package.json of its own, so npm installs here and not into a folder above.
  writeFileSync(anchor, '{ "private": true }\n');
  const windows = process.platform === 'win32';
  try {
    // Only fixed words are passed; the folder goes in as the working directory. npm is a .cmd on
    // Windows, which Node starts only through a shell, so there it is one command line.
    const words = [
      'install',
      `@resvg/resvg-js@${RESVG_VERSION}`,
      '--save-exact',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ];
    const options = { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] };
    if (windows) execFileSync(['npm.cmd', ...words].join(' '), { ...options, shell: true });
    else execFileSync('npm', words, options);
  } catch {
    fail(
      3,
      `app-icons: could not fetch @resvg/resvg-js ${RESVG_VERSION}. The first run needs npm and the internet once.`,
    );
  }
  const loaded = tryLoad(anchor);
  if (!loaded)
    fail(
      3,
      `app-icons: @resvg/resvg-js did not load from ${dir}. Delete that folder and run again.`,
    );
  return loaded;
}

// --- Command line

const HELP = `Usage: node app-icons.mjs <logo.svg> --out <folder> [--tray <mono.svg>] [--mac-padding <0-200>]

Writes into <folder>:
  windows/app.ico                 app icon, ${APP_ICON_SIZES.join(', ')} px
  windows/tray-light.ico          tray icon for a light taskbar (black), ${TRAY_ICON_SIZES.join(', ')} px
  windows/tray-dark.ico           tray icon for a dark taskbar (white), same sizes
  mac/app.icns                    app icon, 16 to 1024 px, on Apple's grid
  mac/app-1024.png                the same at 1024 px
  mac/menubarTemplate.png         menu bar template, ${MENUBAR_SIZES[0]} px (@2x: ${MENUBAR_SIZES[1]} px)
  png/icon-<size>.png             the logo as it is, ${PNG_SIZES.join(', ')} px
  png/tray-light|dark-<size>.png  the tray icons as PNG

--tray         a separate SVG for the tray and menu bar icons; only its shape counts, not its colors.
               Without it, the logo's shape is used.
--mac-padding  clear margin of the macOS icon, in px of 1024 (default ${DEFAULT_MAC_PADDING}, Apple's grid;
               0 when the SVG already has the margin).`;

function fail(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

export function parseArgs(argv) {
  const options = { macPadding: DEFAULT_MAC_PADDING };
  const rest = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--tray') options.tray = argv[++index];
    else if (arg === '--mac-padding') options.macPadding = Number(argv[++index]);
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else rest.push(arg);
  }
  if (options.help) return options;
  if (rest.length !== 1) throw new Error('give exactly one logo SVG');
  if (!options.out) throw new Error('give the output folder with --out');
  if (!Number.isFinite(options.macPadding) || options.macPadding < 0 || options.macPadding > 200)
    throw new Error('--mac-padding takes a number from 0 to 200');
  options.logo = rest[0];
  return options;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    fail(2, `app-icons: ${error.message}. See --help.`);
  }
  if (options.help) return console.log(HELP);
  const out = resolve(options.out);
  const inside = relative(SKILL_DIR, out);
  if (!inside.startsWith('..') && !isAbsolute(inside))
    fail(2, 'app-icons: --out is inside the skill folder. Write into the project instead.');
  const read = (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      fail(2, `app-icons: cannot read ${path}.`);
    }
  };
  const logo = read(options.logo);
  const tray = options.tray ? read(options.tray) : logo;
  const Resvg = loadResvg();
  let files;
  try {
    files = buildIconSet(Resvg, { logo, tray, macPadding: options.macPadding });
  } catch (error) {
    fail(2, `app-icons: the SVG could not be drawn: ${error.message}`);
  }
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(out, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    console.log(`${name}  ${bytes.length} bytes`);
  }
}

// Not `import.meta.main`, which Node has only from 24.2; the setup wizard accepts Node 22.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main(process.argv.slice(2));
