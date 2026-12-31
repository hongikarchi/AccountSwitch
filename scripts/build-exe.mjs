// Build the two app servers into release/engine, as they lie side by side in the installed app:
// - AccountSwitch-engine(.exe): the Rust engine (src/engine), which the PC program starts first.
// - AccountSwitch-setup(.exe): the Node engine (src/server), which the PC program starts in place of a
//   Rust engine that does not run.
// Either opens the page in the browser when it is started alone. The Node engine is the server
// bundled into one CommonJS script, the built page (dist/ui) embedded as assets, injected into a copy
// of the Node runtime running this script (Node single executable application). Run
// `npm run build:web` first (`npm run build:exe` does).
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildControl } from './build-control.mjs';
import { cargoBuild, WITH_C_RUNTIME } from './cargo.mjs';
import { ENGINE_BUNDLE } from './engine-bundle.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const [major, minor] = process.versions.node.split('.').map(Number);
// The executable ships this very runtime, so it must meet the app's own Node requirement.
if (major < 24 || (major === 24 && minor < 15)) {
  console.error(
    `Node 24.15 or later is needed to build the executable (this is ${process.version}).`,
  );
  process.exit(1);
}
const mac = process.platform === 'darwin';
if (process.platform !== 'win32' && !mac) {
  console.error('The executable is built on Windows or macOS.');
  process.exit(1);
}

const out = join(root, 'release', 'engine');
const work = join(out, 'build');
const suffix = mac ? '' : '.exe';
const rustExe = join(out, 'AccountSwitch-engine' + suffix);
const exe = join(out, 'AccountSwitch-setup' + suffix);
rmSync(out, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// SPEC 3.3: the fast control, which is for Windows alone. Both engines hold its files.
const control = mac ? {} : buildControl();
buildRustEngine();

await build({ ...ENGINE_BUNDLE, outfile: join(work, 'main.cjs') });

const ui = join(root, 'dist', 'ui');
const files = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)],
  );
const assets = Object.fromEntries(
  files(ui).map((file) => ['ui/' + relative(ui, file).replaceAll('\\', '/'), file]),
);
if (!assets['ui/index.html']) {
  console.error('dist/ui/index.html is missing; run `npm run build:web` first.');
  process.exit(1);
}
// SPEC 3.11: the AI work settings, with an index of their files (src/core/setup/ai-content.ts).
const content = join(root, 'setup-content');
const contentFiles = files(content).map((file) => relative(content, file).replaceAll('\\', '/'));
for (const path of contentFiles) assets[`setup-content/${path}`] = join(content, path);
const contentIndex = join(work, 'setup-content-index.json');
writeFileSync(contentIndex, JSON.stringify(contentFiles));
assets['setup-content/index.json'] = contentIndex;
// The facts of the setup (src/core/setup-manifest.ts).
const manifest = join(root, 'setup-manifest');
for (const file of files(manifest))
  assets['setup-manifest/' + relative(manifest, file).replaceAll('\\', '/')] = file;
Object.assign(assets, control);
const config = join(work, 'sea-config.json');
writeFileSync(
  config,
  JSON.stringify({
    main: join(work, 'main.cjs'),
    output: join(work, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    // The script is compiled here, not at each start. With this `import()` of what is not in the
    // bundle does not work, and the program runs only on the platform it is built on.
    useCodeCache: true,
    useSnapshot: false,
    assets,
  }),
);
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });
copyFileSync(process.execPath, exe);
if (mac) {
  // Node's signature would no longer match after the injection; remove it first.
  execFileSync('codesign', ['--remove-signature', exe], { stdio: 'inherit' });
} else {
  // Injecting leaves Node's own signature invalid, which some antivirus rates worse than none, so
  // remove it first. Required on CI (GitHub sets CI); optional on a developer machine.
  const signtool = findSigntool();
  if (signtool) execFileSync(signtool, ['remove', '/s', exe], { stdio: 'inherit' });
  else if (process.env.CI) {
    console.error('signtool.exe (Windows SDK) was not found; set SIGNTOOL to its path.');
    process.exit(1);
  } else console.warn('signtool.exe not found: the executable keeps an invalid Node signature.');
}
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules', 'postject', 'dist', 'cli.js'),
    exe,
    'NODE_SEA_BLOB',
    join(work, 'sea-prep.blob'),
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    ...(mac ? ['--macho-segment-name', 'NODE_SEA'] : []),
  ],
  { stdio: 'inherit' },
);
if (mac) {
  // Apple silicon runs no unsigned code: sign it for this machine (ad hoc, no developer ID).
  execFileSync('codesign', ['--sign', '-', '--force', exe], { stdio: 'inherit' });
  chmodSync(exe, 0o755);
}
rmSync(work, { recursive: true, force: true });
for (const file of [rustExe, exe])
  console.log(`Built ${relative(root, file)}, ${(statSync(file).size / 1e6).toFixed(1)} MB`);

function buildRustEngine() {
  const target = join('.build', 'engine-target');
  // Never with the feature `stand-ins`, which is for the tests (ADR-052).
  cargoBuild('src/engine', target, '--release', ...WITH_C_RUNTIME);
  copyFileSync(join(root, target, 'release', 'accountswitch-engine' + suffix), rustExe);
  const built = readFileSync(rustExe);
  const C_RUNTIME = 'VCRUNTIME140';
  const needsIt = 'needs vcruntime140.dll, which a fresh Windows PC does not have';
  const unfit = (why) => {
    console.error(`The Rust engine is not fit to be installed: ${why}.`);
    process.exit(1);
  };
  for (const [name, file] of Object.entries(control)) {
    const content = readFileSync(file);
    if (content.includes(C_RUNTIME)) unfit(`${name} ${needsIt}`);
    const at = built.indexOf(content);
    if (at < 0) unfit(`${name} is not in it as it was built`);
    built.fill(0, at, at + content.length); // What follows looks at the engine alone.
  }
  for (const [trace, why] of [
    ['ACCOUNTSWITCH_TEST', 'it reads what only the tests may set (ADR-052)'],
    [C_RUNTIME, `it ${needsIt}`],
  ])
    if (built.includes(trace)) unfit(why);
}

/** signtool.exe: SIGNTOOL, PATH, or the newest x64 one of the Windows 10/11 SDK. */
function findSigntool() {
  const onPath = (process.env.PATH ?? '')
    .split(';')
    .map((folder) => folder && join(folder, 'signtool.exe'));
  const kits = join(process.env['ProgramFiles(x86)'] ?? '', 'Windows Kits', '10', 'bin');
  let sdk = [];
  try {
    sdk = readdirSync(kits)
      .filter((name) => /^10\.\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((name) => join(kits, name, 'x64', 'signtool.exe'));
  } catch {
    /* No Windows SDK. */
  }
  return [process.env.SIGNTOOL, ...onPath, ...sdk].find((file) => file && existsSync(file));
}
