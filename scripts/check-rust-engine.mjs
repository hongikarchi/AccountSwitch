// `npm run test:rust`: builds the Rust engine (src/engine) and asks it what the tests ask the Node
// engine. Only the files that start an engine run; the others do not depend on which one it is.
// What it does not answer yet is in tests/helpers/engine/rust-not-yet/ and is skipped. Test files
// named after the command run alone; other options go to `node --test`.
import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUST_ENGINE, RUST_PRODUCT } from '../tests/helpers/engine/start-engine.mjs';
import { cargoBuild } from './cargo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (program, args, env) => {
  const { status, error } = spawnSync(program, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  if (error) console.error(`${program}: ${error.message}`);
  if (status) process.exit(status);
  if (error) process.exit(1);
};

const build = (...options) => cargoBuild('src/engine', '.build/engine-target', ...options);

// The page goes into the program (src/engine/build.rs).
run(process.execPath, [join('node_modules', 'vite', 'bin', 'vite.js'), 'build']);
// First as an installed one would be: a test looks whether it knows of the stand-ins (ADR-052).
build();
copyFileSync(RUST_ENGINE, RUST_PRODUCT);
build('--features', 'stand-ins');
const given = process.argv.slice(2);
const isTest = (name) => name.endsWith('.test.mjs');
const all = readdirSync(join(root, 'tests'))
  .filter(isTest)
  .map((name) => join('tests', name))
  .filter((file) => readFileSync(join(root, file), 'utf8').includes('engineTests('));
const files = given.some(isTest) ? given.filter(isTest) : all;
const options = given.filter((option) => !isTest(option));
run(process.execPath, ['--test', ...options, ...files], { ACCOUNTSWITCH_TEST_ENGINE: 'rust' });
