// `npm run test:rust`: builds the coming engine (src/engine) and asks it what the tests ask
// today's. Only the files that start an engine run; the others do not depend on which one it is.
// What it does not answer yet is in tests/helpers/engine/rust-not-yet.json and is skipped.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUST_ENGINE, RUST_PRODUCT } from '../tests/helpers/engine/start-engine.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const userCargo = join(process.env.USERPROFILE ?? '', '.cargo', 'bin', 'cargo.exe');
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

const build = (...options) =>
  run(existsSync(userCargo) ? userCargo : 'cargo', [
    'build',
    '--locked',
    '--manifest-path',
    'src/engine/Cargo.toml',
    '--target-dir',
    '.build/engine-target',
    ...options,
  ]);

// The page goes into the program (src/engine/build.rs).
run(process.execPath, [join('node_modules', 'vite', 'bin', 'vite.js'), 'build']);
// First as an installed one would be: a test looks whether it knows of the stand-ins (ADR-052).
build();
copyFileSync(RUST_ENGINE, RUST_PRODUCT);
build('--features', 'stand-ins');
const files = readdirSync(join(root, 'tests'))
  .filter((name) => name.endsWith('.test.mjs'))
  .map((name) => join('tests', name))
  .filter((file) => readFileSync(join(root, file), 'utf8').includes('engineTests('));
run(process.execPath, ['--test', ...files], { ACCOUNTSWITCH_TEST_ENGINE: 'rust' });
