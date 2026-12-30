// What the Rust engine knows of the setup without asking Node (ADR-059, ADR-061), as JSON.
// src/engine/build.rs runs this and puts the answer into the program, so that each fact stays where
// it is.
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { PASEO_PLUGIN, RETIRED_SETTINGS, skillsOf } from '../src/core/setup/ai-settings.ts';
import { FIND_PACKAGES } from '../src/core/setup/checks.ts';
import { sha256Hex } from '../src/core/setup/edit-file.ts';
import { NEWS_CLAUDE } from '../src/core/setup/hook-switch.ts';
import { HOSTS, MAX_REDIRECTS } from '../src/core/setup/install-download.ts';
import { KNOWN, LOOK, TERMINALS } from '../src/core/setup/install-in-use.ts';
import { NODE_FILES, RELEASES } from '../src/core/setup/install-latest.ts';
import { findSigned } from '../src/core/setup/install-signed.ts';
import {
  BROADCAST_SETTING_CHANGE,
  READ_USER_PATH,
  SET_EXECUTION_POLICY,
  SET_USER_VARIABLE,
  WRITE_USER_PATH,
} from '../src/core/setup/install-windows.ts';
import {
  BLENDER_PLACE,
  catalogFor,
  PINS,
  RHINO_SETTINGS,
  RHINOMCP_LAUNCHER,
} from '../src/core/setup/manifest.ts';
import { CLONE_HINT, LOW_USAGE_NOTICE, QUESTION_NEWS } from '../src/core/setup/own-hooks.ts';
import { RETIRED_SKILL_FILES } from '../src/core/setup/retired-skill-files.ts';
import { CLOSE_TRAY_COMMAND } from '../src/core/setup/rhinomcp-tray.ts';
import { PROGRAMS, SPOKEN, WRITTEN } from '../src/core/setup/shared-mcp.ts';
import { previousRhino } from '../src/core/setup/window-control.ts';
import { SNAPSHOT_SCRIPT } from '../src/core/system/environment.ts';
import { MAC_FOLDERS, NODE_FOLDERS } from '../src/core/system/program-places.ts';

const switchOf = ({ name, script, hooks }) => ({
  name,
  script: script.join('/'),
  events: hooks.map(({ event }) => event),
  hooks,
});
const content = loadAiContent();
/** A check only compares the files, so their hashes do. */
const hashes = (files) =>
  Object.fromEntries(files.map(([relative, text]) => [relative, sha256Hex(text)]));
const mapped = (of, value) =>
  Object.fromEntries(Object.entries(of).map(([name, it]) => [name, value(it)]));
const plugin = `paseo/plugins/${PASEO_PLUGIN}/`;
const facts = {
  catalogs: {
    win32: catalogFor('win32'),
    darwin: catalogFor('darwin'),
    other: catalogFor('other'),
  },
  macFolders: MAC_FOLDERS,
  switches: {
    questionNews: { ...switchOf(QUESTION_NEWS), claude: NEWS_CLAUDE },
    lowUsageNotice: switchOf(LOW_USAGE_NOTICE),
    cloneHint: switchOf(CLONE_HINT),
  },
  check: {
    snapshotScript: SNAPSHOT_SCRIPT,
    findPackages: FIND_PACKAGES,
    blenderPlace: BLENDER_PLACE,
    rhinoSettings: RHINO_SETTINGS,
    control: PINS.control,
    previousRhino,
    rhinomcpLauncher: RHINOMCP_LAUNCHER,
    trayCommand: CLOSE_TRAY_COMMAND,
    installers: {
      ...mapped(NODE_FILES, (file) => ({ file: file('*') })),
      ...mapped(RELEASES, ({ repo, asset }) => ({ repo, pattern: asset.source })),
    },
    downloads: { hosts: mapped(HOSTS, (paths) => paths.source), redirects: MAX_REDIRECTS },
    sharedMcp: { written: WRITTEN, programs: PROGRAMS, spoken: SPOKEN },
    ai: {
      rules: content.get('claude/CLAUDE.md'),
      settings: JSON.parse(content.get('claude/settings.json')),
      paseo: JSON.parse(content.get('paseo/config.json')),
      skills: Object.fromEntries(skillsOf(content).map(([name, files]) => [name, hashes(files)])),
      plugin: PASEO_PLUGIN,
      pluginFiles: hashes(
        [...content].flatMap(([path, text]) =>
          path.startsWith(plugin) ? [[path.slice(plugin.length), text]] : [],
        ),
      ),
      retiredSettings: RETIRED_SETTINGS,
      retiredFiles: RETIRED_SKILL_FILES,
    },
  },
  install: {
    nodeFolders: { win32: NODE_FOLDERS, darwin: MAC_FOLDERS },
    inUse: { look: LOOK, known: KNOWN, terminals: TERMINALS },
    userSettings: {
      readPath: READ_USER_PATH,
      writePath: WRITE_USER_PATH,
      broadcast: BROADCAST_SETTING_CHANGE,
      setVariable: SET_USER_VARIABLE,
      setPolicy: SET_EXECUTION_POLICY,
    },
    signed: { 'ego-mac': findSigned('ego-mac') },
  },
};
process.stdout.write(JSON.stringify(facts));
