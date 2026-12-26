// Prints, as JSON, the programs one setup check of the Node engine starts on this computer, in their
// order, so that the probe in Rust starts the same ones (scripts/measure-engine.mjs). It runs the
// check once, in the made-up home its environment names. `env`: what a program is given besides.
import { homedir } from 'node:os';
import { realCheckDeps } from '../../src/core/setup/check-deps.ts';
import { runChecks } from '../../src/core/setup/run-checks.ts';
import { runCommand } from '../../src/core/system/commands.ts';

const before = { ...process.env };
const commands = [];
const run = (request) => {
  const { program, args, timeoutMs, env = {} } = request;
  const more = Object.entries(env).filter(([name, value]) => value && before[name] !== value);
  commands.push({
    program,
    args,
    timeoutMs,
    env: Object.fromEntries(more.filter(([name]) => name.toLowerCase() !== 'path')),
  });
  return runCommand(request);
};
await runChecks(
  realCheckDeps({
    run,
    home: homedir(),
    exclusive: (task) => task(),
    dataDirectory: process.env.ACCOUNTSWITCH_DATA,
  }),
);
console.log(JSON.stringify(commands));
