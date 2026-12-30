// SPEC 3.11: what the check says of the AI work settings, by the engine under test, on pretend
// computers. The plan itself is tested in ai-settings.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { prefsText } from '../src/core/setup/ai-settings-prefs.ts';
import {
  PASEO_PLUGIN,
  placesOf,
  planAiSettings,
  SKILL_MANIFEST,
  skillsOf,
} from '../src/core/setup/ai-settings.ts';
import { DEFAULT_TIMEOUTS } from '../src/core/setup/check-deps.ts';
import { catalogFor } from '../src/core/setup/manifest.ts';
import { runChecks } from './helpers/engine/checks.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const content = loadAiContent();
const SKILLS = skillsOf(content).length;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** A pretend computer with Paseo, Codex CLI and Node on it, and nothing of the settings yet. */
function computer(platform = 'win32') {
  const mac = platform === 'darwin';
  const { join, basename } = mac ? posix : win32;
  const home = mac ? '/Users/tester' : 'C:\\Users\\tester';
  const local = `${home}\\AppData\\Local`;
  const paseo = `${local}\\Programs\\Paseo`;
  const pc = {
    home,
    join,
    data: join(home, 'data'),
    codex: true,
    config: {},
    places: placesOf(platform, home),
    files: new Map(
      (mac
        ? ['/Applications/Paseo.app/Contents/Resources/bin/paseo', '/usr/bin/node']
        : [
            `${paseo}\\Paseo.exe`,
            `${paseo}\\resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js`,
            'C:\\Tools\\node.exe',
          ]
      ).map((path) => [path, 'program']),
    ),
  };
  const read = (path) => pc.files.has(path) && Buffer.from(pc.files.get(path));
  const deps = {
    platform,
    home,
    env: mac ? { PATH: '/usr/bin' } : { PATH: 'C:\\Tools', LOCALAPPDATA: local },
    startPath: '/usr/bin',
    dataDirectory: pc.data,
    concurrency: 6,
    timeouts: DEFAULT_TIMEOUTS,
    exists: (path) => pc.files.has(path),
    listFolders: () => [],
    listFiles: () => [],
    readFile: (path) => read(path) || undefined,
    readFileLater: async (path) => read(path) || undefined,
    executable: (provider) => (provider === 'codex-cli' && pc.codex ? 'codex' : undefined),
    exclusive: (task) => task(),
    run: async ({ program }) => ({
      code: /^paseo/i.test(basename(program)) ? 0 : 1,
      stdout: JSON.stringify({ path: '', value: pc.config }),
      stderr: '',
      timedOut: false,
    }),
  };
  pc.check = async () => {
    const item = catalogFor(platform).items.find(({ id }) => id === 'ai-settings');
    const { id, pinnedVersion, ...said } = (await runChecks(deps, [item])).results[0];
    return said;
  };
  /** Everything a press of 설치 writes. */
  pc.install = () => {
    pc.config = JSON.parse(content.get('paseo/config.json'));
    const reader = {
      platform,
      home,
      read: deps.readFile,
      exists: deps.exists,
      codex: pc.codex,
      node: true,
      paseo: { kind: 'ok', config: pc.config },
    };
    const written = {};
    for (const { id, apply } of planAiSettings(content, reader, { written })) {
      if (apply?.kind === 'file') {
        pc.files.set(apply.path, apply.text);
        if (apply.hash) written[id] = apply.hash;
      }
      for (const [relative, text] of apply?.files ?? [])
        pc.files.set(join(apply.folder, ...relative.split('/')), text);
      if (apply?.kind === 'skill') pc.manifest(apply.folder, Object.fromEntries(apply.files));
      if (apply?.kind === 'paseo-plugin') pc.config.plugins = apply.register;
    }
    pc.files.set(join(pc.data, 'ai-settings.json'), prefsText({ written, cloneHint: true }));
    return pc;
  };
  pc.manifest = (folder, files) => {
    const hashes = Object.entries(files).map(([relative, text]) => [relative, sha256(text)]);
    pc.files.set(
      join(folder, SKILL_MANIFEST),
      JSON.stringify({ version: 1, files: Object.fromEntries(hashes) }),
    );
  };
  return pc;
}

const PLUGIN_LINE = 'Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다.';
const BACKUP = '바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업합니다.';
const labels = ({ parts }) => parts.map(({ label, ok }) => (ok ? label : `${label} X`));

for (const platform of ['win32', 'darwin']) {
  test(`${platform}: nothing there is all to put in, and what a press writes is all done`, async () => {
    const pc = computer(platform);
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
        { id: 'agents-skills', label: `Codex CLI 스킬 ${SKILLS}개 중 ${SKILLS}개 남음`, ok: false },
        { id: 'paseo', label: 'Paseo 설정 2개 중 2개 남음', ok: false },
      ],
    });
    const done = await pc.install().check();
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
  });
}

test('what the user changed, what an earlier version wrote and what is missing are told apart', async () => {
  const pc = computer().install();
  const { rules, settings, skills } = pc.places;
  const [[changed, [[file]]], [older, files]] = skillsOf(content);
  pc.files.set(rules, '# My own rules\n');
  pc.files.set(pc.join(skills, changed, ...file.split('/')), 'changed by hand');
  // An earlier version's whole folder: its manifest knows the text, and a file that has left since.
  const before = { ...Object.fromEntries(files), 'SKILL.md': 'older', 'old/gone.md': 'gone' };
  for (const [relative, text] of Object.entries(before))
    pc.files.set(pc.join(skills, older, ...relative.split('/')), text);
  pc.manifest(pc.join(skills, older), before);
  const { model, ...rest } = JSON.parse(pc.files.get(settings));
  pc.files.set(settings, JSON.stringify(rest));
  delete pc.config.daemon.relay;
  const said = await pc.check();
  assert.equal(said.status, 'missing');
  assert.equal(
    said.message,
    `채워 넣기 2개 · 새 버전 1개. 고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 ${changed})는 ` +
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
});

test('without Codex CLI, and with settings nobody can read, those rows are not to do', async () => {
  const pc = computer();
  pc.codex = false;
  pc.install();
  pc.files.set(pc.places.settings, '{ not JSON');
  const said = await pc.check();
  assert.equal(said.status, 'installed');
  assert.deepEqual(labels(said), ['전체 규칙', `스킬 ${SKILLS}개`, 'Paseo 설정 2개']);
});

test('the line about the Paseo plugin says what happens to the switch of its plugins', async () => {
  const pc = computer().install();
  delete pc.config.plugins;
  for (const [enabled, more] of [
    [true, ''],
    [false, ' Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다.'],
  ]) {
    pc.config.pluginsEnabled = enabled;
    assert.equal((await pc.check()).message, `새로 넣기 1개. ${PLUGIN_LINE}${more}`);
  }
  // One of the same name in another folder is the user's.
  pc.config.plugins = { [PASEO_PLUGIN]: { source: 'directory', path: 'D:\\mine' } };
  const said = await pc.check();
  assert.equal(said.status, 'installed');
  assert.equal(labels(said).at(-1), 'Paseo 설정');
});
