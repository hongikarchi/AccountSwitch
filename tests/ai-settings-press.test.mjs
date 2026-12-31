// SPEC 3.11: what a press of 설치 does to the rules, the settings and Paseo, by the engine under test, on
// pretend computers with the content that ships. Its skills are in ai-settings-press-skills.test.mjs, and
// what the row says before a press is in ai-settings-check.test.mjs.
import assert from 'node:assert/strict';
import {
  content,
  onPc,
  paseoWith,
  PLUGIN,
  sha256,
  shippedRules,
  SKILL,
  skillFiles,
} from './helpers/ai-settings-pc.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { exit } from './helpers/setup-install-helpers.mjs';

const { test } = engineTests();

const shippedSettings = JSON.parse(content.get('claude/settings.json'));
const shippedPaseo = JSON.parse(content.get('paseo/config.json'));
/** The note about Rhino that versions before 0.3.35 wrote into the rules (#288). */
const RHINO_NOTE =
  '<!-- accountswitch:start -->\n## Rhino tools (written by AccountSwitch)\n\n- Use `rhino`.\n<!-- accountswitch:end -->';
const OWN_NOTE = '<!-- accountswitch:other:start -->\nkept\n<!-- accountswitch:other:end -->';

// --- The rule files

test('someone else’s rule file goes to the backup whole; a block of ours in it stays, the retired note goes', () =>
  onPc({}, async ({ rules, text, put, kept, press }) => {
    const mine = `## 언어\n- 한국어\n\n${RHINO_NOTE}\n\n${OWN_NOTE}\n`;
    put(rules, mine);
    assert.equal((await press()).rows['전체 규칙'], 'replace');
    assert.equal(text(rules), `${shippedRules}\n${OWN_NOTE}\n`);
    assert.equal(kept('claude', 'CLAUDE.md'), mine);
    assert.deepEqual((await press()).rows, {});
  }));

test('a rule file of ours is known again: only the content went on, or someone changed it', () =>
  onPc({}, async ({ rules, choices, text, json, put, press }) => {
    const older = '# Older\n';
    put(choices, { version: 1, written: { 'rules:claude': sha256('# Older') } });
    // The note that something else wrote into it since is no change by the user.
    put(rules, `${older}\n${RHINO_NOTE}\n`);
    assert.equal((await press()).rows['전체 규칙'], 'update');
    assert.equal(text(rules), shippedRules);
    assert.equal(json(choices).written['rules:claude'], sha256(shippedRules.trimEnd()));

    put(rules, `${shippedRules}\n${RHINO_NOTE}\n`);
    assert.deepEqual((await press()).rows, { '전체 규칙': 'update' });
    assert.equal(text(rules), shippedRules);
    put(rules, shippedRules.replaceAll('\n', '\r\n'));
    assert.deepEqual((await press()).rows, {});
    put(rules, `${shippedRules}\n## Mine\n`);
    assert.deepEqual((await press()).rows, { '전체 규칙': 'replace' });
    assert.equal(text(rules), shippedRules);
  }));

test('a rule file that is not plain UTF-8 is left alone', () =>
  onPc({ codex: true }, async ({ files, rules, agents, put, hasBackup, press }) => {
    const unreadable = [
      Buffer.from('\ufeff# 규칙', 'utf16le'),
      Buffer.from([0x23, 0x20, 0xb1, 0xd4, 0xc4, 0xa2]), // CP949
      Buffer.from('# rules', 'utf16le'), // Without its mark each byte is also one of UTF-8.
    ];
    for (const own of unreadable) {
      put(rules, own);
      put(agents, own);
      const { status, rows } = await press();
      assert.equal(status, 'done');
      assert.equal(rows['전체 규칙'] ?? rows['Codex CLI 규칙'], undefined);
      assert.deepEqual([files.store.get(rules), files.store.get(agents)], [own, own]);
    }
    assert.equal(hasBackup(), false);
  }));

// --- settings.json

test('the settings get only what they lack, in the form that the file has', () =>
  onPc({}, async ({ settings, text, json, put, kept, press }) => {
    const own = {
      theme: 'dark',
      model: 'sonnet',
      permissions: { allow: ['Bash(git *)'] },
      hooks: { x: 1 },
    };
    put(settings, JSON.stringify(own, null, 4) + '\n');
    const { rows, message } = await press();
    assert.equal(rows['Claude 설정'], 'fill');
    assert.match(message, /채워 넣기 1개\(Claude 설정\)/);
    assert.deepEqual(json(settings), {
      ...shippedSettings,
      ...own,
      permissions: { ...own.permissions, ...shippedSettings.permissions },
    });
    assert.match(text(settings), /^\{\n {4}"theme": "dark",\n {4}"model": "sonnet",\n/);
    assert.deepEqual(JSON.parse(kept('claude', 'settings.json')), own);
    assert.deepEqual((await press()).rows, {});
  }));

test('settings that are no JSON, or no group, are left alone', () =>
  onPc({}, async ({ settings, text, put, hasBackup, press }) => {
    for (const own of ['{ not json', '[]', '"text"']) {
      put(settings, own);
      const { status, rows } = await press();
      assert.deepEqual([status, rows['Claude 설정']], ['done', undefined]);
      assert.equal(text(settings), own);
    }
    assert.equal(hasBackup(), false);
  }));

test('a setting that only an earlier version shipped goes, unless the user set it otherwise (#288)', () =>
  onPc({}, async ({ settings, json, put, kept, press }) => {
    const retired = { advisorModel: 'opus', skipWorkflowUsageWarning: true };
    for (const name of Object.keys(retired)) assert.ok(!(name in shippedSettings), name);
    put(settings, { ...shippedSettings, ...retired });
    assert.equal((await press()).rows['Claude 설정'], 'fill');
    assert.deepEqual(json(settings), shippedSettings);
    assert.deepEqual(JSON.parse(kept('claude', 'settings.json')), {
      ...shippedSettings,
      ...retired,
    });

    const mine = { ...shippedSettings, advisorModel: 'fable', skipWorkflowUsageWarning: false };
    put(settings, mine);
    assert.deepEqual((await press()).rows, {});
    assert.deepEqual(json(settings), mine);
  }));

test('the long window that an earlier version gave a model goes, and only that', () =>
  onPc({}, async ({ settings, json, put, press }) => {
    const { modelSettings } = shippedSettings;
    const others = {
      ...modelSettings,
      sonnet: { autoCompactWindow: 500000 },
      haiku: { autoCompactWindow: 'auto' },
      other: { autoCompactWindow: '1000000' },
      empty: {},
    };
    const long = {
      opus: { autoCompactWindow: 1000000, effortLevel: 'high' },
      'model.1': { autoCompactWindow: 1000000 },
    };
    put(settings, { ...shippedSettings, modelSettings: { ...long, ...others } });
    assert.equal((await press()).rows['Claude 설정'], 'fill');
    assert.deepEqual(json(settings), {
      ...shippedSettings,
      modelSettings: { opus: { effortLevel: 'high' }, ...others },
    });
    assert.deepEqual((await press()).rows, {});

    // The window for all models decides: ours, also when it comes only now, but not one of the user's.
    const { autoCompactWindow, ...without } = shippedSettings;
    put(settings, { ...without, modelSettings: { ...long, ...others } });
    assert.equal((await press()).rows['Claude 설정'], 'fill');
    assert.equal(json(settings).autoCompactWindow, autoCompactWindow);
    assert.equal('model.1' in json(settings).modelSettings, false);
    for (const own of [400000, 'auto']) {
      const mine = {
        ...shippedSettings,
        autoCompactWindow: own,
        modelSettings: { ...long, ...others },
      };
      put(settings, mine);
      assert.deepEqual((await press()).rows, {});
      assert.deepEqual(json(settings), mine);
    }
  }));

const handler = (home, script, more) => ({
  type: 'command',
  command: 'node',
  args: [home('.claude', 'skills', ...script.split('/'))],
  ...more,
});

test('our hooks come beside the user’s own, once', () =>
  onPc({ node: true }, async ({ home, settings, choices, json, put, press }) => {
    const notice = handler(home, 'account-switch/scripts/low-usage.mjs', { timeout: 5 });
    const hint = (tool) => ({
      matcher: tool,
      hooks: [
        handler(home, 'paseo-workflow/scripts/clone-hint.mjs', {
          if: `${tool}(* clone *)`,
          async: true,
        }),
      ],
    });
    for (const script of [notice, hint('Bash').hooks[0]].map((it) => it.args[0]))
      assert.ok(content.has(`claude/${script.split('.claude\\')[1].replaceAll('\\', '/')}`));
    const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] };
    const own = { UserPromptSubmit: [mine], PostToolUse: [mine], Stop: [mine] };
    put(settings, { ...shippedSettings, hooks: own });
    assert.equal((await press()).rows['Claude 설정'], 'fill');
    const both = {
      UserPromptSubmit: [mine, { hooks: [notice] }],
      PostToolUse: [mine, hint('Bash'), hint('PowerShell')],
      Stop: [mine],
    };
    assert.deepEqual(json(settings), { ...shippedSettings, hooks: both });
    assert.deepEqual((await press()).rows, {});

    // The one after a clone is the user's to take out from then on; the notice has a switch.
    put(settings, { ...shippedSettings, hooks: own });
    assert.deepEqual((await press()).rows, { 'Claude 설정': 'fill' });
    assert.deepEqual(json(settings).hooks, { ...own, UserPromptSubmit: both.UserPromptSubmit });
    put(settings, { ...shippedSettings, hooks: own });
    put(choices, { ...json(choices), lowUsageNotice: false });
    assert.deepEqual((await press()).rows, {});
  }));

test('hooks of a form that nobody knows are left alone, and without Node none of ours comes', async () => {
  await onPc({ node: true }, async ({ settings, json, put, press }) => {
    for (const hooks of [[], { UserPromptSubmit: {}, PostToolUse: {} }]) {
      put(settings, { ...shippedSettings, hooks });
      assert.equal((await press()).rows['Claude 설정'], undefined);
      assert.deepEqual(json(settings).hooks, hooks);
    }
  });
  await onPc({}, async ({ settings, json, press }) => {
    assert.equal((await press()).rows['Claude 설정'], 'add');
    assert.deepEqual(json(settings), shippedSettings);
  });
});

// --- Paseo

test('Paseo gets only what it lacks, and its providers whole with the user’s own among them', async () => {
  const mine = { mine: { enabled: true }, copilot: { enabled: true } };
  const paseo = paseoWith({ daemon: { relay: { enabled: false } }, agents: { providers: mine } });
  await onPc({ paseo }, async ({ home, put, kept, press }) => {
    put(home('.paseo', 'config.json'), 'as it was');
    assert.equal((await press()).rows['Paseo 설정'], 'fill');
    const { providers } = shippedPaseo.agents;
    const all = { ...mine, ...providers, copilot: mine.copilot };
    assert.deepEqual(paseo.config.agents.providers, all);
    const sets = paseo.told.filter((it) => it.startsWith('daemon config set '));
    const names = sets.map((it) => it.split(' ')[3]);
    assert.equal(names.filter((it) => it.startsWith('agents.providers')).length, 1);
    // What is set stays, also when it is off.
    assert.equal(names.includes('daemon.relay.enabled'), false);
    assert.deepEqual(paseo.config.daemon, {
      ...shippedPaseo.daemon,
      relay: { enabled: false },
    });
    assert.equal(paseo.config.agents.resumeOnStartup, true);
    assert.equal(paseo.told[sets.length], 'reload');
    assert.equal(kept('paseo', 'config.json'), 'as it was');
    assert.deepEqual((await press()).rows, {});
  });
});

test('Paseo whose settings nobody can read is left alone', async () => {
  const paseo = paseoWith([]);
  await onPc({ paseo }, async ({ press }) => {
    const { status, rows } = await press();
    assert.equal(status, 'done');
    assert.equal(rows['Paseo 설정'] ?? rows['Paseo 플러그인'], undefined);
    assert.deepEqual(paseo.told, []);
  });
});

test('the plugin of Paseo is put in once, kept up to date, and never switched on again', async () => {
  const mine = { other: { source: 'directory', path: 'D:\\mine' } };
  const paseo = paseoWith({ ...structuredClone(shippedPaseo), plugins: { ...mine } });
  await onPc({ paseo }, async ({ home, text, put, kept, press }) => {
    const folder = home('.paseo', 'accountswitch', PLUGIN);
    const file = home('.paseo', 'accountswitch', PLUGIN, 'index.server.ts');
    const newest = content.get(`paseo/plugins/${PLUGIN}/index.server.ts`);
    const { rows, message } = await press();
    assert.equal(rows['Paseo 플러그인'], 'add');
    assert.match(message, /자동으로 정리합니다\.$/);
    assert.deepEqual(paseo.told, [`plugin install ${folder}`]);
    const ours = { source: 'directory', path: folder };
    assert.deepEqual(paseo.config.plugins, { ...mine, [PLUGIN]: ours });
    assert.deepEqual((await press()).rows, {});

    const off = { [PLUGIN]: { ...ours, enabled: false } };
    paseo.config.plugins = structuredClone(off);
    assert.deepEqual((await press()).rows, {});
    put(file, 'older\n');
    paseo.told = [];
    assert.deepEqual((await press()).rows, { 'Paseo 플러그인': 'update' });
    assert.deepEqual(paseo.told, [`plugin reload ${PLUGIN}`]);
    assert.deepEqual(paseo.config.plugins, off);
    assert.equal(text(file), newest);
    assert.equal(kept('paseo', 'accountswitch', PLUGIN, 'index.server.ts'), 'older\n');

    // One of the same name in another folder is the user's.
    const theirs = { [PLUGIN]: { source: 'directory', path: 'D:\\theirs' } };
    paseo.config.plugins = structuredClone(theirs);
    put(file, 'older\n');
    assert.deepEqual((await press()).rows, {});
    assert.deepEqual([paseo.config.plugins, text(file)], [theirs, 'older\n']);
  });
});

test('with Paseo closed its settings take the plugin, and plugins that are off stay off', async () => {
  const mine = { other: { source: 'directory', path: 'D:\\mine' } };
  const paseo = paseoWith({ pluginsEnabled: false, plugins: { ...mine } });
  paseo.isClosed = true;
  await onPc({ paseo }, async ({ pc, paths, press }) => {
    pc.env.PASEO_HOME = 'D:\\paseo';
    const { status, message } = await press();
    assert.equal(status, 'done');
    assert.match(message, /꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다\.$/);
    const path = `D:\\paseo\\accountswitch\\${PLUGIN}`;
    assert.deepEqual(paseo.config.plugins, { ...mine, [PLUGIN]: { source: 'directory', path } });
    assert.equal(paseo.config.pluginsEnabled, false);
    assert.ok(paths().includes(`${path}\\index.server.ts`));
    assert.match(pc.log(), /Paseo가 켜져 있지 않아서 다음에 켤 때 적용됩니다\./);
    assert.match(pc.log(), /Paseo 플러그인은 Paseo를 다음에 켤 때 적용됩니다\./);
  });
});

test('when Paseo refuses a setting the row says that it failed, and the next press sets it', async () => {
  const paseo = paseoWith({ plugins: {} });
  const { answer } = paseo;
  paseo.answer = (request) => (request.args.includes('set') ? exit(1, 'refused') : answer(request));
  await onPc({ paseo }, async ({ press }) => {
    const { status, reason } = await press();
    assert.deepEqual([status, reason], ['failed', 'AI_SETTINGS_FAILED']);
    // The plugin does not need the setting.
    assert.deepEqual(Object.keys(paseo.config), ['plugins']);
    assert.deepEqual(Object.keys(paseo.config.plugins), [PLUGIN]);
    paseo.answer = answer;
    assert.deepEqual((await press()).rows, { 'Paseo 설정': 'fill' });
  });
});

// --- What the row says, and what is remembered

test('of what was changed the row names three, and says how many more there are', () =>
  onPc({}, async ({ skill, put, press }) => {
    const names = ['app-control', 'code-manager', 'law-db', 'secret-store', 'ui-review'];
    for (const name of names) put(skill('SKILL.md', name), 'someone else’s\n');
    const { message } = await press();
    const three = '스킬 app-control, 스킬 code-manager, 스킬 law-db';
    assert.match(
      message,
      new RegExp(
        `^새로 넣기 \\d+개\\. 고쳐져 있거나 따로 있던 5개\\(${three} 외 2개\\)는 백업한 뒤 ` +
          '새 버전으로 바꿨습니다\\. 백업은 ~/\\.claude/backups/accountswitch-ai-settings-[\\d-]+ 에 있습니다\\.$',
      ),
    );
  }));

test('saved choices that nobody can read, or of an earlier version, count for nothing (#83, #114)', () =>
  onPc({}, async ({ rules, choices, json, put, press }) => {
    const written = { 'rules:claude': sha256(shippedRules.trimEnd()) };
    const older = { branchPrefix: 'team', mode: 'replace', keep: ['rules:claude', 1] };
    for (const saved of [
      '{ broken',
      'null',
      '[]',
      { written: [1] },
      { version: 1, ...older, written: { ...written, bad: 1 } },
    ]) {
      put(choices, saved);
      put(rules, 'mine\n');
      assert.equal((await press()).rows['전체 규칙'], 'replace', JSON.stringify(saved));
      assert.deepEqual(json(choices), { version: 1, written });
    }
  }));

test('on a Mac everything has its place below the home folder', async () => {
  const paseo = paseoWith({});
  await onPc({ mac: true, node: true, codex: true, paseo }, async (mac) => {
    const { home, rules, text, put, json, kept, press } = mac;
    put(rules, 'mine\n');
    const { status, message, rows } = await press();
    assert.equal(status, 'done');
    assert.match(message, /백업은 ~\/\.claude\/backups\/accountswitch-ai-settings-[\d-]+ 에/);
    assert.equal(text('/Users/tester/.claude/CLAUDE.md'), shippedRules);
    assert.equal(text('/Users/tester/.codex/AGENTS.md'), shippedRules);
    assert.equal(kept('claude', 'CLAUDE.md'), 'mine\n');
    for (const root of ['.claude', '.agents'])
      for (const [relative, data] of Object.entries(skillFiles(SKILL)))
        assert.equal(text(`/Users/tester/${root}/skills/${SKILL}/${relative}`), data);
    const script = '/Users/tester/.claude/skills/account-switch/scripts/low-usage.mjs';
    const [notice] = json('/Users/tester/.claude/settings.json').hooks.UserPromptSubmit;
    assert.deepEqual(notice.hooks[0].args, [script]);
    assert.equal(paseo.config.plugins[PLUGIN].path, home('.paseo', 'accountswitch', PLUGIN));
    assert.equal(rows['Paseo 설정'], 'fill');
    assert.deepEqual((await press()).rows, {});
  });
});
