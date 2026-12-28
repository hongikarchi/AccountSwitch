// Loaded into every Node of connection-programs.test.mjs (NODE_OPTIONS). In one that is there under the
// name of gh or git it plays that program, with the arguments that the engine gave; any other runs
// what it was started for.
import { basename } from 'node:path';

const name = basename(process.execPath, '.exe');
if (['gh', 'git'].includes(name)) {
  // Node has made a path of the first argument, which it takes for a script.
  process.argv.splice(1, 1, name, basename(process.argv[1]));
  await import(`./fake-${name}.mjs`);
}
