// The comparison with a record itself (tests/helpers/engine/recorded.mjs), and that a start leaves the
// files of Claude Code and Codex CLI alone.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { compareRecorded, recordOf } from './helpers/engine/recorded.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();

const prepare = ({ directory, home }) => {
  for (const folder of ['.claude', '.codex', 'work']) mkdirSync(join(home, folder));
  const config = { numStartups: 3, projects: { [home]: { history: ['반쪽 \ud83d'] } }, odd: {} };
  writeFileSync(join(home, '.claude.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(home, '.claude', 'history'), Buffer.from([0xff, 0x00, 0x0a]));
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "invented"\r\n');
};

test('the engine starts, answers the launcher and ends, and leaves what was recorded', (t) =>
  compareRecorded(t, {
    prepare,
    work: async ({ ask, home }) => {
      const [status, { platform, ...launcher }] = await ask('GET', '/api/v1/launcher');
      assert.equal(platform, process.platform);
      return [
        [status, launcher],
        await ask('POST', '/api/v1/launcher/open', {
          provider: 'claude-cli',
          folder: join(home, 'work'),
        }),
        await ask('GET', '/api/v1/nothing'),
      ];
    },
  }));

test('one byte more, a new or a missing file and another answer are found, and nothing else', async () => {
  const config = ({ home }) => join(home, '.codex', 'config.toml');
  const [none, again, byte, more, gone, answer, folders] = await Promise.all(
    [
      () => [1],
      () => [1],
      (it) => (appendFileSync(config(it), '\n'), [1]),
      ({ directory }) => (writeFileSync(join(directory, 'more'), ''), [1]),
      (it) => (rmSync(config(it)), [1]),
      () => [2],
      ({ home }) => [home, JSON.stringify(JSON.stringify({ at: join(home, 'a', 'b') }))],
    ].map((work) => recordOf({ prepare, work })),
  );
  assert.equal(again, none);
  assert.doesNotMatch(none, /claude|codex/);
  const added = (record) => record.split('\n').filter((line) => !none.split('\n').includes(line));
  assert.deepEqual(added(byte), [
    String.raw`home/.codex/config.toml: "file: model = \"invented\"\r\n\n"`,
  ]);
  assert.deepEqual(added(more), ['data/more: "file: "']);
  assert.deepEqual(added(gone), ['home/.codex/config.toml: null']);
  assert.deepEqual(added(answer), ['0: 2']);
  // The folder of the run has another name each time.
  assert.deepEqual(added(folders), [
    '0: "ROOT/home"',
    `1: ${JSON.stringify(JSON.stringify(JSON.stringify({ at: 'ROOT/home/a/b' })))}`,
  ]);
});

test('a folder of this computer is not recorded', () =>
  assert.rejects(
    recordOf({ work: () => [join(homedir(), 'something')] }),
    /a folder of this computer/,
  ));
