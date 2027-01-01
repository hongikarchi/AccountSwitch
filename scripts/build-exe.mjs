// Build the app server, the engine (src/engine), into release/engine as it lies in the installed app:
// AccountSwitch-engine(.exe). It opens the page in the browser when it is started alone. Run
// `npm run build:web` first (`npm run build:exe` does): the built page (dist/ui) goes into it.
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildControl } from './build-control.mjs';
import { cargoBuild, WITH_C_RUNTIME } from './cargo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const mac = process.platform === 'darwin';
if (process.platform !== 'win32' && !mac) {
  console.error('The executable is built on Windows or macOS.');
  process.exit(1);
}

const out = join(root, 'release', 'engine');
const suffix = mac ? '' : '.exe';
const exe = join(out, 'AccountSwitch-engine' + suffix);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// SPEC 3.3: the fast control, which is for Windows alone. The engine holds its files.
const control = mac ? {} : buildControl();
const target = join('.build', 'engine-target');
// Never with the feature `stand-ins`, which is for the tests (ADR-052).
cargoBuild('src/engine', target, '--release', ...WITH_C_RUNTIME);
copyFileSync(join(root, target, 'release', 'accountswitch-engine' + suffix), exe);
const built = readFileSync(exe);
const C_RUNTIME = 'VCRUNTIME140';
const needsIt = 'needs vcruntime140.dll, which a fresh Windows PC does not have';
const unfit = (why) => {
  console.error(`The engine is not fit to be installed: ${why}.`);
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
console.log(`Built ${relative(root, exe)}, ${(statSync(exe).size / 1e6).toFixed(1)} MB`);
