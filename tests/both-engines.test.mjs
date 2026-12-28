// The comparison of the two engines itself (tests/helpers/engine/both-engines.mjs), with what the
// coming one can do so far: it leaves the files of Claude Code and Codex CLI alone.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareEngines } from './helpers/engine/both-engines.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);
const needsBoth = { skip: engine === 'node' && 'asks the Rust engine too' };

const prepare = ({ directory, home }) => {
  mkdirSync(join(directory, 'profiles')); // The coming engine makes it once it has the accounts.
  for (const folder of ['.claude', '.codex', 'work']) mkdirSync(join(home, folder));
  const config = { numStartups: 3, projects: { [home]: { history: ['반쪽 \ud83d'] } }, odd: {} };
  writeFileSync(join(home, '.claude.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(home, '.claude', 'history'), Buffer.from([0xff, 0x00, 0x0a]));
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "invented"\r\n');
};

test('both engines start, answer the launcher and end, and leave the same', needsBoth, () =>
  compareEngines({
    prepare,
    work: async ({ ask, home }) => [
      await ask('GET', '/api/v1/launcher'),
      await ask('POST', '/api/v1/launcher/open', {
        provider: 'claude-cli',
        folder: join(home, 'work'),
      }),
      await ask('GET', '/api/v1/nothing'),
    ],
  }),
);

test('one byte more, a missing file or another answer is found', needsBoth, async () => {
  const differs = (work, message) =>
    assert.rejects(compareEngines({ prepare, work }), (error) => error.message.includes(message));
  await differs(({ home, by }) => {
    appendFileSync(join(home, '.codex', 'config.toml'), by === 'node' ? '\n' : '\r\n');
  }, 'the engines left different files');
  await differs(({ directory, by }) => {
    if (by === 'node') writeFileSync(join(directory, 'more'), '');
  }, 'the engines left different files');
  await differs(({ by }) => by, 'the engines answered differently');
});
