// The checks of the setup by the engine under test (ADR-061), on the pretend computer of a test: its
// `deps`, which the Node engine calls and the Rust one asks for (pc-answers.mjs).
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { catalogFor } from '../../../src/core/setup/manifest.ts';
import { runChecks as nodeChecks } from '../../../src/core/setup/run-checks.ts';
import { answerFor } from './pc-answers.mjs';
import { engine, RUST_ENGINE } from './start-engine.mjs';

/** As `runChecks` of run-checks.ts. */
export const runChecks = engine === 'rust' ? rustChecks : nodeChecks;

async function rustChecks(
  deps,
  items = catalogFor(deps.platform).items,
  { requireCommand = false } = {},
) {
  const { pc, failed, close } = await answerFor(deps, { items, requireCommand });
  try {
    const child = spawn(RUST_ENGINE, ['--setup-check'], {
      env: {
        SystemRoot: process.env.SystemRoot,
        ACCOUNTSWITCH_DATA: join(tmpdir(), 'accountswitch-no-such-data'),
        ACCOUNTSWITCH_TEST_STAND_INS: JSON.stringify({ pc }),
      },
      windowsHide: true,
    });
    const [output, errors] = await Promise.all([text(child.stdout), text(child.stderr)]);
    // It says something there only when a question failed, or when it is wrong itself.
    if (errors && !failed()) throw new Error(errors);
    return JSON.parse(output).report;
  } finally {
    close();
  }
}
