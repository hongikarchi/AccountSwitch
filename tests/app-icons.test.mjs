// The app-icons skill (#188): one made-up SVG in, the whole icon set out, checked by file headers
// and sizes. The rasterizer comes from this repository's devDependency, so nothing is fetched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

const script = new URL(
  '../setup-content/claude/skills/app-icons/scripts/app-icons.mjs',
  import.meta.url,
);
const {
  APP_ICON_SIZES,
  ICNS_TYPES,
  MENUBAR_SIZES,
  PNG_SIZES,
  RESVG_VERSION,
  TRAY_ICON_SIZES,
  buildIconSet,
  parseArgs,
} = await import(script);

// A green tile with a white dot, wider than tall so the centering is exercised too.
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 24">
  <rect x="3" width="24" height="24" rx="5" fill="#11aa44"/><circle cx="15" cy="12" r="6" fill="#fff"/>
</svg>`;
const TRAY = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
  <circle cx="8" cy="8" r="7" fill="#e03"/></svg>`;

/** Width, height and straight RGBA of one of our PNGs (filter 0 on every row). */
function readPng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(bytes.toString('latin1', 12, 16), 'IHDR');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const idat = bytes.indexOf('IDAT', 0, 'latin1');
  const raw = inflateSync(bytes.subarray(idat + 4, idat + 4 + bytes.readUInt32BE(idat - 4)));
  const rgba = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++)
    raw.copy(rgba, row * width * 4, row * (width * 4 + 1) + 1, (row + 1) * (width * 4 + 1));
  return { width, height, rgba };
}

const pixel = ({ width, rgba }, x, y) => [
  ...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
];

function icoSizes(bytes) {
  assert.deepEqual([...bytes.subarray(0, 4)], [0, 0, 1, 0]);
  const count = bytes.readUInt16LE(4);
  return Array.from({ length: count }, (_, index) => {
    const entry = 6 + index * 16;
    assert.equal(bytes.readUInt16LE(entry + 6), 32, 'bits per pixel');
    const end = bytes.readUInt32LE(entry + 12) + bytes.readUInt32LE(entry + 8);
    assert.ok(end <= bytes.length, 'frame inside the file');
    return bytes[entry] || 256;
  });
}

const files = buildIconSet(Resvg, { logo: LOGO });

test('the rasterizer pin is the one this repository tests with', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.devDependencies['@resvg/resvg-js'], RESVG_VERSION);
});

test('the set holds every file it promises, and nothing else', () => {
  assert.deepEqual(
    Object.keys(files).sort(),
    [
      'mac/app-1024.png',
      'mac/app.icns',
      'mac/menubarTemplate.png',
      'mac/menubarTemplate@2x.png',
      ...PNG_SIZES.map((size) => `png/icon-${size}.png`),
      ...TRAY_ICON_SIZES.flatMap((size) => [
        `png/tray-dark-${size}.png`,
        `png/tray-light-${size}.png`,
      ]),
      'windows/app.ico',
      'windows/tray-dark.ico',
      'windows/tray-light.ico',
    ].sort(),
  );
});

test('the Windows icons are ICO files with every size', () => {
  assert.deepEqual(icoSizes(files['windows/app.ico']), APP_ICON_SIZES);
  assert.deepEqual(icoSizes(files['windows/tray-light.ico']), TRAY_ICON_SIZES);
  assert.deepEqual(icoSizes(files['windows/tray-dark.ico']), TRAY_ICON_SIZES);
});

test('the macOS icon is an ICNS whose entries are PNGs of the right size', () => {
  const icns = files['mac/app.icns'];
  assert.equal(icns.toString('latin1', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  const seen = [];
  for (let offset = 8; offset < icns.length; offset += icns.readUInt32BE(offset + 4)) {
    const type = icns.toString('latin1', offset, offset + 4);
    const png = readPng(icns.subarray(offset + 8, offset + icns.readUInt32BE(offset + 4)));
    assert.equal(png.width, png.height);
    seen.push([type, png.width]);
  }
  assert.deepEqual(seen, ICNS_TYPES);
});

test('the PNGs have their sizes, and the logo is centered on a clear square', () => {
  for (const size of PNG_SIZES) {
    const png = readPng(files[`png/icon-${size}.png`]);
    assert.deepEqual([png.width, png.height], [size, size]);
  }
  const big = readPng(files['png/icon-256.png']);
  assert.deepEqual(pixel(big, 128, 128), [255, 255, 255, 255], 'the dot');
  assert.deepEqual(pixel(big, 128, 40), [0x11, 0xaa, 0x44, 255], 'the tile, straight alpha');
  assert.equal(pixel(big, 128, 5)[3], 0, 'clear above the wide drawing');
  // Apple's grid: a clear margin of 100 of 1024 px around the macOS icon.
  const mac = readPng(files['mac/app-1024.png']);
  assert.equal(pixel(mac, 512, 120)[3], 0);
  assert.equal(pixel(mac, 512, 200)[3], 255);
});

test('tray icons are black for a light taskbar, white for a dark one, and a black template', () => {
  for (const [name, color] of [
    ['light', [0, 0, 0]],
    ['dark', [255, 255, 255]],
  ]) {
    const png = readPng(files[`png/tray-${name}-32.png`]);
    assert.deepEqual(pixel(png, 16, 16), [...color, 255], name);
    assert.equal(pixel(png, 16, 1)[3], 0, `${name}: clear outside the shape`);
  }
  for (const [name, size] of [
    ['mac/menubarTemplate.png', MENUBAR_SIZES[0]],
    ['mac/menubarTemplate@2x.png', MENUBAR_SIZES[1]],
  ]) {
    const png = readPng(files[name]);
    assert.equal(png.width, size);
    for (let offset = 0; offset < png.rgba.length; offset += 4)
      assert.deepEqual([...png.rgba.subarray(offset, offset + 3)], [0, 0, 0], name);
  }
});

test('a separate tray SVG gives the tray its own shape', () => {
  const own = buildIconSet(Resvg, { logo: LOGO, tray: TRAY, macPadding: 0 });
  const tray = readPng(own['png/tray-light-32.png']);
  assert.equal(pixel(tray, 1, 1)[3], 0, 'the corner of a circle is clear');
  assert.notDeepEqual(own['png/tray-light-32.png'], files['png/tray-light-32.png']);
  // No margin: the wide drawing fills the width, so its tile reaches higher than with the margin.
  assert.equal(pixel(readPng(own['mac/app-1024.png']), 512, 120)[3], 255);
});

test('the command line asks for one SVG and an output folder', () => {
  assert.throws(() => parseArgs(['--out', 'x']), /one logo SVG/);
  assert.throws(() => parseArgs(['a.svg']), /--out/);
  assert.throws(() => parseArgs(['a.svg', '--out', 'x', '--mac-padding', '300']), /0 to 200/);
  assert.deepEqual(parseArgs(['a.svg', '--out', 'x', '--tray', 't.svg']), {
    logo: 'a.svg',
    out: 'x',
    tray: 't.svg',
    macPadding: 100,
  });
});

test('macOS reads the ICNS back with its own tool', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-icons-'));
  try {
    const logo = join(dir, 'logo.svg');
    writeFileSync(logo, LOGO);
    execFileSync(process.execPath, [fileURLToPath(script), logo, '--out', join(dir, 'out')]);
    execFileSync('iconutil', [
      '-c',
      'iconset',
      join(dir, 'out/mac/app.icns'),
      '-o',
      join(dir, 'x.iconset'),
    ]);
    assert.equal(readdirSync(join(dir, 'x.iconset')).length, ICNS_TYPES.length);
    assert.ok(existsSync(join(dir, 'x.iconset/icon_16x16.png')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
