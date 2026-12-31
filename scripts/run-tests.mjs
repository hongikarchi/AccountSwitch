// `npm test`: runs the tests. Those that start an engine get the one of src/engine built first, with
// the page in it. `--engine` runs only these and `--other` only the rest: the two jobs of
// .github/workflows/release.yml that run side by side. Test files named after the command run alone;
// other options go to `node --test`.
import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE, PRODUCT } from '../tests/helpers/engine/start-engine.mjs';
import { cargoBuild } from './cargo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const node = (...args) => {
  const { status, error } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
};
const isTest = (name) => name.endsWith('.test.mjs');
const startsEngine = (file) => readFileSync(join(root, file), 'utf8').includes('engineTests(');

const given = process.argv.slice(2);
let files = given.filter(isTest);
if (!files.length)
  files = readdirSync(join(root, 'tests'))
    .filter(isTest)
    .map((name) => join('tests', name));
if (given.includes('--engine')) files = files.filter(startsEngine);
if (given.includes('--other')) files = files.filter((file) => !startsEngine(file));

if (files.some(startsEngine)) {
  // The page goes into the program (src/engine/build.rs).
  node(join('node_modules', 'vite', 'bin', 'vite.js'), 'build');
  const build = (...options) => cargoBuild('src/engine', '.build/engine-target', ...options);
  // First as an installed one would be: a test looks whether it knows of the stand-ins (ADR-052).
  build();
  copyFileSync(ENGINE, PRODUCT);
  build('--features', 'stand-ins');
}
const options = given.filter((it) => !isTest(it) && it !== '--engine' && it !== '--other');
node('--test', ...options, ...files);
