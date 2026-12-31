// `npm start`: builds the engine (src/engine) with the page in it and runs it, with the options that
// follow (SPEC 2.5). It opens the page in the browser.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargoBuild } from './cargo.mjs';

// A folder of its own: Windows keeps the file of a program that runs, and the tests build theirs.
const target = join('.build', 'start-target');
cargoBuild('src/engine', target);
const name = `accountswitch-engine${process.platform === 'win32' ? '.exe' : ''}`;
const program = fileURLToPath(new URL(join('..', target, 'debug', name), import.meta.url));
process.exitCode = spawnSync(program, process.argv.slice(2), { stdio: 'inherit' }).status ?? 1;
