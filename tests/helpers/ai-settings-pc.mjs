// A pretend computer for the AI work settings (SPEC 3.11), with a press of 설치 on it by the engine under
// test, and the content that ships.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, posix, win32 } from 'node:path';
import { setupContent } from './setup-content.mjs';
import { exit, itemOf, LOCAL, ok, until, withRunner } from './setup-install-helpers.mjs';
import { withMacRunner } from './setup-mac-helpers.mjs';

export const content = setupContent();
export const shippedRules = content.get('claude/CLAUDE.md').trimEnd() + '\n';
/** The files of a shipped skill by their paths in its folder. */
export const skillFiles = (name) =>
  Object.fromEntries(
    [...content]
      .filter(([path]) => path.startsWith(`claude/skills/${name}/`))
      .map(([path, text]) => [path.split('/').slice(3).join('/'), text]),
  );
/** One with a file in a folder. Not `secret-store`: the log hides what comes after such a name. */
export const SKILL = 'code-to-kakao';
/** In the folder of a skill that AccountSwitch wrote: what it wrote. */
export const MANIFEST = '.accountswitch-managed.json';
export const PLUGIN = 'accountswitch-archive-merged';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Paseo, which keeps what it is told. `isClosed`: only its command line answers. */
export function paseoWith(config) {
  const paseo = { config, told: [], isClosed: false };
  paseo.answer = ({ args, env }) => {
    if (args.includes('node-script')) {
      // Without this Paseo.exe would open a window.
      assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
      args = args.slice(4);
    }
    const told = args.join(' ');
    if (told === 'daemon config get --json') return ok(JSON.stringify({ value: paseo.config }));
    paseo.told.push(told);
    if (args[2] === 'set') {
      const names = args[3].split('.');
      const last = names.pop();
      let at = paseo.config;
      for (const name of names) at = at[name] ??= {};
      at[last] = JSON.parse(args[4]);
      return ok();
    }
    if (paseo.isClosed) return exit(1);
    if (args[1] === 'install')
      (paseo.config.plugins ??= {})[PLUGIN] = { source: 'directory', path: args[2] };
    return ok();
  };
  return paseo;
}

/** A pretend computer with only what is named here on it; `paseo` is one of `paseoWith`. */
export function onPc({ mac, node, codex, paseo }, body) {
  const programs = [
    ...(node ? [mac ? '/usr/bin/node' : 'C:\\Program Files\\nodejs\\node.exe'] : []),
    ...(codex ? [mac ? '/opt/homebrew/bin/codex' : `${LOCAL}\\..\\Roaming\\npm\\codex.cmd`] : []),
    ...(paseo && mac ? ['/Applications/Paseo.app/Contents/Resources/bin/paseo'] : []),
    ...(paseo && !mac
      ? ['Paseo.exe', 'resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js'].map(
          (file) => `${LOCAL}\\Programs\\Paseo\\${file}`,
        )
      : []),
  ];
  const options = {
    present: programs.map((path) => (mac ? path : win32.normalize(path))),
    machinePath: 'C:\\Program Files\\nodejs',
    on: (request, name) => (name.toLowerCase() === 'paseo' ? paseo.answer(request) : undefined),
  };
  return (mac ? withMacRunner : withRunner)(options, ({ runner, pc, mac: aMac, directory }) =>
    body(computer(aMac ?? pc, runner, directory, mac ? posix : win32)),
  );
}

function computer(pc, runner, directory, { join: at, sep }) {
  const { files } = pc;
  const home = pc.check.home;
  const paths = () => [...files.store.keys()];
  const inFolder = (folder) =>
    paths()
      .filter((path) => path.startsWith(folder + sep))
      .map((path) => path.slice(folder.length + 1).split(sep));
  Object.assign(pc.check, {
    dataDirectory: directory,
    listFiles: (folder) => inFolder(folder).flatMap(([name, ...below]) => (below[0] ? [] : name)),
    listFolders: (folder) => [
      ...new Set(inFolder(folder).flatMap(([name, ...below]) => (below[0] ? name : []))),
    ],
  });
  const text = (path) => files.store.get(path)?.toString();
  const json = (path) => JSON.parse(text(path));
  const put = (path, data) => {
    const isWhole = typeof data === 'string' || Buffer.isBuffer(data);
    files.store.set(path, Buffer.from(isWhole ? data : JSON.stringify(data)));
  };
  const skill = (relative = '', name = SKILL, root = '.claude') =>
    at(home, root, 'skills', name, relative);
  const backups = at(home, '.claude', 'backups');
  // Not `pc.log()`, which has every skill's file of a like name too.
  const log = () => text(paths().find((path) => /setup-[\d-]+\.log$/.test(path))) ?? '';
  return {
    pc,
    files,
    paths,
    text,
    json,
    put,
    skill,
    home: (...names) => at(home, ...names),
    rules: at(home, '.claude', 'CLAUDE.md'),
    agents: at(home, '.codex', 'AGENTS.md'),
    settings: at(home, '.claude', 'settings.json'),
    choices: join(directory, 'ai-settings.json'),
    /** Puts files into a skill as AccountSwitch would have written them. */
    older(changed, name = SKILL, root) {
      const manifest = skill(MANIFEST, name, root);
      const written = files.store.has(manifest) ? json(manifest).files : {};
      for (const [relative, data] of Object.entries(changed)) {
        put(skill(relative, name, root), data);
        written[relative] = sha256(data);
      }
      put(manifest, { version: 1, files: written });
    },
    /** What the backup has at `claude/…`, `agents/…`, `codex/…` or `paseo/…`. */
    kept(...names) {
      const end = sep + names.join(sep);
      const path = paths().find((it) => it.startsWith(backups) && it.endsWith(end));
      return path && text(path);
    },
    hasBackup: () => paths().some((path) => path.startsWith(backups)),
    /** What the row says then, what was done to each target, and which files went. */
    async press() {
      const before = log().length;
      await runner.start({ items: ['ai-settings'], mode: 'check' });
      const row = () => itemOf(runner.progress(), 'ai-settings');
      await until(() => ['done', 'failed'].includes(row().status));
      const { status, reason, message } = row();
      if (status === 'failed') await runner.cancel();
      await runner.settled();
      const lines = log().slice(before).split('\n');
      const said = lines.map((line) => line.replace(/^\[[\d:]+\] /, ''));
      const done = said.map((line) => /^(.+): (add|fill|update|replace) \(.+\)$/.exec(line));
      return {
        status,
        reason,
        message,
        rows: Object.fromEntries(done.flatMap((it) => (it ? [[it[1], it[2]]] : []))),
        removed: said.flatMap((line) => /^지움: (.+)$/.exec(line)?.[1] ?? []),
      };
    },
  };
}
