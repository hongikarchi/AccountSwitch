// SPEC 3.11: what the check says of the AI work settings before and after a press, by the engine under
// test, on pretend computers. The plan itself is tested in ai-settings.test.mjs.
import assert from 'node:assert/strict';
import { content, onPc, paseoWith, PLUGIN, SKILL } from './helpers/ai-settings-pc.mjs';
import { runChecks } from './helpers/engine/checks.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { catalogFor } from './helpers/setup-facts.mjs';

const { test } = engineTests();

const SKILLS = new Set(
  [...content.keys()].flatMap((path) => /^claude\/skills\/([^/]+)\//.exec(path)?.[1] ?? []),
).size;

/** A pretend computer with Paseo, Codex CLI and Node on it, and nothing of the settings yet. */
const computer = (options, body) => {
  const paseo = paseoWith({});
  return onPc({ node: true, codex: true, paseo, ...options }, (it) => {
    const item = catalogFor(it.pc.check.platform).items.find(({ id }) => id === 'ai-settings');
    return body({
      ...it,
      config: paseo.config,
      async check() {
        const { id, pinnedVersion, ...said } = (await runChecks(it.pc.check, [item])).results[0];
        return said;
      },
    });
  });
};
/** The same after a press of 설치. */
const settled = (options, body) =>
  computer(options, async (it) => {
    assert.equal((await it.press()).status, 'done');
    return body(it);
  });

const PLUGIN_LINE = 'Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다.';
const BACKUP = '바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업합니다.';
const labels = ({ parts }) => parts.map(({ label, ok }) => (ok ? label : `${label} X`));

for (const mac of [false, true]) {
  const name = `${mac ? 'darwin' : 'win32'}: nothing there is all to put in, and what a press writes is all done`;
  test(name, () =>
    computer({ mac }, async (pc) => {
      assert.deepEqual(await pc.check(), {
        status: 'missing',
        message:
          `새로 넣기 ${2 * SKILLS + 4}개 · 채워 넣기 1개. ${PLUGIN_LINE} ` +
          'Paseo의 플러그인 기능도 켭니다.',
        detail: BACKUP,
        parts: [
          { id: 'rules:claude', label: '전체 규칙', ok: false },
          { id: 'rules:codex', label: 'Codex CLI 규칙', ok: false },
          { id: 'settings', label: 'Claude 설정', ok: false },
          { id: 'skills', label: `스킬 ${SKILLS}개 중 ${SKILLS}개 남음`, ok: false },
          {
            id: 'agents-skills',
            label: `Codex CLI 스킬 ${SKILLS}개 중 ${SKILLS}개 남음`,
            ok: false,
          },
          { id: 'paseo', label: 'Paseo 설정 2개 중 2개 남음', ok: false },
        ],
      });
      assert.equal((await pc.press()).status, 'done');
      const done = await pc.check();
      assert.equal(done.status, 'installed');
      assert.equal(done.message, undefined);
      assert.equal(done.detail, undefined);
      assert.deepEqual(labels(done), [
        '전체 규칙',
        'Codex CLI 규칙',
        'Claude 설정',
        `스킬 ${SKILLS}개`,
        `Codex CLI 스킬 ${SKILLS}개`,
        'Paseo 설정 2개',
      ]);
    }),
  );
}

test('what the user changed, what an earlier version wrote and what is missing are told apart', () =>
  settled({}, async (pc) => {
    pc.put(pc.rules, '# My own rules\n');
    pc.put(pc.skill('SKILL.md'), 'changed by hand');
    // As an earlier version wrote it, with a file that has left since.
    pc.older({ 'SKILL.md': 'older', 'old/gone.md': 'gone' }, 'app-icons');
    const { model, ...rest } = pc.json(pc.settings);
    pc.put(pc.settings, rest);
    delete pc.config.daemon.relay;
    const said = await pc.check();
    assert.equal(said.status, 'missing');
    assert.equal(
      said.message,
      `채워 넣기 2개 · 새 버전 1개. 고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 ${SKILL})는 ` +
        '백업한 뒤 새 버전으로 바꿉니다.',
    );
    assert.equal(said.detail, BACKUP);
    assert.deepEqual(labels(said), [
      '전체 규칙 X',
      'Codex CLI 규칙',
      'Claude 설정 X',
      `스킬 ${SKILLS}개 중 2개 남음 X`,
      `Codex CLI 스킬 ${SKILLS}개`,
      'Paseo 설정 2개 중 1개 남음 X',
    ]);
  }));

test('without Codex CLI, and with settings nobody can read, those rows are not to do', () =>
  settled({ codex: false }, async (pc) => {
    pc.put(pc.settings, '{ not JSON');
    const said = await pc.check();
    assert.equal(said.status, 'installed');
    assert.deepEqual(labels(said), ['전체 규칙', `스킬 ${SKILLS}개`, 'Paseo 설정 2개']);
  }));

test('the line about the Paseo plugin says what happens to the switch of its plugins', () =>
  settled({}, async (pc) => {
    delete pc.config.plugins;
    for (const [enabled, more] of [
      [true, ''],
      [false, ' Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다.'],
    ]) {
      pc.config.pluginsEnabled = enabled;
      assert.equal((await pc.check()).message, `새로 넣기 1개. ${PLUGIN_LINE}${more}`);
    }
    // One of the same name in another folder is the user's.
    pc.config.plugins = { [PLUGIN]: { source: 'directory', path: 'D:\\mine' } };
    const said = await pc.check();
    assert.equal(said.status, 'installed');
    assert.equal(labels(said).at(-1), 'Paseo 설정');
  }));
