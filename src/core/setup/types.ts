// The shapes of the setup catalog and of /api/v1/setup. Types only and no Node imports, so the page
// can `import type` from here. Everything in the catalog is plain data that survives JSON.

export type SetupGroupId =
  | 'base'
  | 'claude'
  | 'codex'
  | 'paseo'
  | 'rhino'
  | 'blender'
  | 'slack'
  | 'ai';

/** Where an item applies; without `platforms`, Windows only (SPEC 1, 3.11). */
export type SetupPlatform = 'win32' | 'darwin';

/** SPEC 3.11: how the AI work settings meet what the PC already has. */
export type AiSettingsMode = 'fill' | 'replace';

/** One row of the AI work settings plan (SPEC 3.11). */
export type AiSettingsAction = 'add' | 'same' | 'fill' | 'update' | 'keep' | 'replace' | 'skip';

export interface AiSettingsRow {
  /** Stable: `rules:claude`, `rules:codex`, `settings`, `skill:<name>`, `agents-skill:<name>`, `paseo`. */
  id: string;
  part: 'rules' | 'settings' | 'skill' | 'paseo';
  /** The place on this PC, with `~` for the home folder. */
  target: string;
  action: AiSettingsAction;
  /** A plain Korean line: what gets added, or why the row is skipped. */
  detail?: string;
  /** Whether the row can be switched to 내 것 유지 (`keep`) before the run. */
  canKeep: boolean;
}

/** GET /api/v1/setup/ai-settings */
export interface AiSettingsPlan {
  /** The saved mode; `fill` before the first save. */
  mode: AiSettingsMode;
  /** The plan for the asked mode, or for the saved one. */
  rows: AiSettingsRow[];
}

/** PUT /api/v1/setup/ai-settings */
export interface AiSettingsSave {
  mode: AiSettingsMode;
  /** Row ids switched to 내 것 유지 for the next run. */
  keep: string[];
}

export interface SetupGroup {
  id: SetupGroupId;
  label: string;
  description: string;
  /** Optional groups stay unchecked until the user ticks the group (SPEC 3.3). */
  optional: boolean;
  /** A terminal program: auto mode needs one of these ticked (SPEC 3.2). */
  cli?: boolean;
  /** Its card starts ticked on the program screen (SPEC 3.2, Paseo). */
  defaultPicked?: boolean;
}

/** One version command. `versionPattern` is a regular expression whose first group is the version. */
export interface VersionCommand {
  program: string;
  args: string[];
  versionPattern?: string;
}

// Paths below may hold %NAME% variables, plus %DOCUMENTS% for the user's real Documents folder. macOS
// paths use %HOME% (SPEC 3.12).
export type CheckSpec =
  /** Every command must succeed; the first one gives the version. */
  | {
      kind: 'command';
      commands: VersionCommand[];
      /** Folders to look in when the program is not on PATH (SPEC 3.5 step 2). */
      knownFolders: string[];
      /**
       * Also installed when one of these files exists, even if the command fails. Not after an
       * install, where the command itself has to answer (SPEC 3.4).
       */
      orFilesExist?: string[];
      /**
       * Which found versions count as fine, when wider than what gets installed: Node installs the
       * newest LTS, but any `>=22` is left alone. Without it, the item's `pinnedVersion`.
       */
      acceptVersion?: string;
      /**
       * macOS: `stub` exists before Apple's developer tools do, and running it opens Apple's install
       * window. It counts as a program only when `selector -p` succeeds and the folder it prints
       * holds `tool` (SPEC 3.12).
       */
      developerTools?: { selector: string; stub: string; tool: string };
    }
  /** Installed when `executable(provider)` in src/core/cli.ts resolves. */
  | { kind: 'cli'; provider: 'claude-cli' | 'codex-cli'; versionPattern: string }
  | {
      kind: 'environment';
      /** Must be on the user PATH. */
      userPathFolder: string;
      /** User variables that must hold these values. */
      userVariables: Record<string, string>;
      /** CurrentUser execution policies that allow local scripts. */
      allowedPolicies: string[];
    }
  /** `py -<python> -m pip show` must find every package. */
  | {
      kind: 'pip';
      launcher: string;
      knownFolders: string[];
      python: string;
      packages: string[];
    }
  /** macOS: `<program> -c <script> <packages>` must find every package, without pip (SPEC 3.12). */
  | { kind: 'python-packages'; program: string; knownFolders: string[]; packages: string[] }
  /** macOS: every folder is on the PATH of new terminals (SPEC 3.12). */
  | { kind: 'shell-path'; folders: string[] }
  /** Installed when `path`, or one of `orPaths`, exists. */
  | { kind: 'file'; path: string; orPaths?: string[] }
  /**
   * `<root>\<version>[\<marker>]` must exist; another version folder means 버전 다름. Without a
   * `version`, the newest version folder counts (holding `marker`, if given) and is the found version.
   */
  | { kind: 'versioned-folder'; root: string; version?: string; marker?: string }
  /**
   * A user-scope server in `~/.claude.json`, read inside DefaultLogin.exclusive, or with `client:
   * 'codex'` a server in `~/.codex/config.toml` (SPEC 3.7).
   */
  | {
      kind: 'mcp';
      name: string;
      client?: 'codex';
      /** Package and version expected in the registered command (uvx servers). */
      package?: string;
      version?: string;
      /** The launcher file the registered command must run, in place of a package (SPEC 3.3). */
      launcher?: string;
      /** Packages the command must also carry as `--with <spec>`; without one it is re-added. */
      with?: string[];
      /** Address expected of an HTTP server. */
      url?: string;
    }
  /**
   * A Claude Code plugin installed for the user: `id` (`<plugin>@<marketplace>`), or one of `orIds`
   * (the same plugin from another marketplace), in `~/.claude/plugins/installed_plugins.json` with
   * scope `user`, and not turned off in `~/.claude/settings.json` (SPEC 3.3, Slack). It says nothing
   * about a sign-in: that lives with Claude Code's credentials, which no check reads.
   */
  | { kind: 'claude-plugin'; id: string; orIds?: string[] }
  /**
   * Blender only ever runs from its known folder, `--version` only. One elsewhere is only read about
   * in the registry's Uninstall keys, by a `DisplayName` matching `uninstallNamePattern` (SPEC 3.3).
   */
  | {
      kind: 'blender';
      root: string;
      folderPattern: string;
      preferredFolder: string;
      program: string;
      versionPattern: string;
      uninstallNamePattern: string;
    }
  /** A module file in the add-ons folder that is also listed in userpref.blend. */
  | { kind: 'blender-addon'; addonsFolder: string; userPrefs: string; module: string }
  /** `file` holds exactly `blenderStartupScript(module)` (src/core/setup/blender-startup.ts). */
  | { kind: 'blender-startup'; file: string; module: string }
  /** `file` holds exactly `rhinomcpLauncher()` (src/core/setup/rhinomcp-launcher.ts). */
  | { kind: 'launcher'; file: string }
  /** Every row of the AI work settings plan is 같음 or 건너뜀 (SPEC 3.11). */
  | { kind: 'ai-settings' }
  /** `settings.daemon.keepRunningAfterQuit` is true in Paseo's desktop settings (SPEC 3.3). */
  | { kind: 'paseo-settings'; file: string }
  /** The parts of SPEC 3.8 the wizard sets: 1, 2, 4 and 5. */
  | {
      kind: 'rhino-settings';
      settingsFile: string;
      /** Part 2: appended to Rhino's start commands; rhinomcp's `mcpstart`. */
      startupCommand: string;
      /** Part 5: appended after `startupCommand`; closes rhinomcp's tray (ADR-013). */
      trayCloseCommand: string;
      /** Part 4, one file for each terminal program; only for a program that is there. */
      roleNotes: {
        id: string;
        provider: 'claude-cli' | 'codex-cli';
        /** The program's name, in what the user reads. */
        name: string;
        file: string;
      }[];
      roleNoteStart: string;
      roleNoteEnd: string;
    };

/**
 * What an install step does, for the runner. The checks never execute these.
 * `declinedExitCodes`: the exit codes that mean the user said no to the elevation prompt, which ends
 * the item as ELEVATION_DECLINED and does not start the fallback (SPEC 3.6).
 */
export type InstallStep =
  /** `<program> <args>`; the arguments are complete, standard flags included (SPEC 3.3). */
  | { kind: 'winget'; program: string; id: string; args: string[]; declinedExitCodes: number[] }
  /** `irm <url> | iex`. `insideClaudeLock`: inside DefaultLogin.exclusive (SPEC 3.7). */
  | { kind: 'powershell-script'; url: string; insideClaudeLock?: boolean }
  /** Puts back the build a stopped Claude Code update left out; nothing otherwise (SPEC 3.10). */
  | { kind: 'claude-restore' }
  /**
   * Download `url`, refuse it unless it hashes to `sha256`, the value the project publishes, then run
   * `<program> <args>`, where `<file>` stands for the download (SPEC 3.3).
   */
  | {
      kind: 'download-installer';
      url: string;
      sha256: string;
      program: string;
      args: string[];
      declinedExitCodes: number[];
    }
  /**
   * The same with the newest release of `source`, found when the step runs together with the
   * SHA-256 its publisher states (SPEC 3.3, latest installers).
   */
  | {
      kind: 'download-latest';
      source: LatestSource;
      program: string;
      args: string[];
      declinedExitCodes: number[];
    }
  /** `prefix`: where npm installs, in place of the prefix of the Node that runs it (SPEC 3.12). */
  | { kind: 'npm-global'; package: string; prefix?: string }
  /** macOS: open Apple's install window for its developer tools; the user presses 설치 there. */
  | { kind: 'developer-tools'; program: string }
  /**
   * macOS: save the install script through the host list, then run the saved copy with `shell`.
   * `insideClaudeLock`: inside DefaultLogin.exclusive (SPEC 3.7).
   */
  | {
      kind: 'shell-script';
      url: string;
      shell: string;
      env?: Record<string, string>;
      insideClaudeLock?: boolean;
    }
  /**
   * macOS: the newest archive of `source`, checked against its publisher's hash, unpacked without
   * its top folder. `file`: one file of it goes to `to`. `folder`: the whole of it becomes `to`,
   * which is never replaced when it exists (SPEC 3.12).
   */
  | {
      kind: 'unpack-latest';
      source: LatestSource;
      place: { file: string; to: string } | { folder: string };
    }
  /** macOS: the newest disk image of `source`; `app` of it is copied into `folder` (SPEC 3.12). */
  | { kind: 'mac-app'; source: LatestSource; app: string; folder: string }
  /**
   * macOS: the newest disk image of `release`, which has no hash from its publisher. Its signature
   * is checked in place of one before it is attached, then as `mac-app` (SPEC 3.12, ADR-020).
   */
  | { kind: 'mac-signed-app'; release: SignedRelease; app: string; folder: string }
  /**
   * Ends the item `needs-user` with `message` while `image` runs: the name `tasklist` shows on
   * Windows, the process name `pgrep -x` takes on macOS. Nothing is stopped (SPEC 3.3, Slack app).
   */
  | { kind: 'stop-if-running'; image: string; message: string }
  /** `uv python install <version>`, with the uv found on PATH or in `folders`. */
  | { kind: 'uv-python'; version: string; folders: string[] }
  /** `uv pip install --python <program> --break-system-packages <missing>` (SPEC 3.12). */
  | { kind: 'uv-pip'; program: string; folders: string[]; packages: string[] }
  /** macOS: add the folders the terminal PATH lacks to the shell profile (SPEC 3.12). */
  | { kind: 'shell-path'; folders: string[] }
  | { kind: 'pip'; launcher: string; python: string; packages: string[] }
  /** `<program> install <package> [<version>]`; without a version, the newest on Yak. */
  | { kind: 'yak'; program: string; package: string; version?: string }
  /** `claude <args>` inside DefaultLogin.exclusive (SPEC 3.7). */
  | { kind: 'claude-mcp-add'; args: string[] }
  /** `codex <args>`; it replaces an entry of the same name in place (SPEC 3.7). */
  | { kind: 'codex-mcp-add'; args: string[] }
  /**
   * `claude plugin install <plugin>@<marketplace> --scope user` inside DefaultLogin.exclusive, and
   * when the marketplace is not known yet, the same with `--marketplace <source>`. The item then
   * ends `needs-user` with `signIn`: only the user can sign in (SPEC 3.3, Slack).
   */
  | {
      kind: 'claude-plugin-install';
      plugin: string;
      marketplace: string;
      source: string;
      signIn: string;
    }
  | {
      kind: 'environment';
      userPathFolder: string;
      userVariables: Record<string, string>;
      executionPolicy: string;
    }
  /**
   * Download `url`, refuse it unless it hashes to `sha256`, save it as `saveAs` and let `blender`
   * install and enable `module` with telemetry consent off. Never `--factory-startup` (SPEC 3.3).
   * With no `userPrefs` yet and an older `X.Y` folder in `versionsFolder` than `series`, the old
   * settings are copied first, because saving the prefs ends Blender's offer to import them.
   */
  | {
      kind: 'blender-addon';
      url: string;
      sha256: string;
      saveAs: string;
      module: string;
      blender: string;
      userPrefs: string;
      versionsFolder: string;
      series: string;
    }
  /** Write `blenderStartupScript(module)` to `file`, replacing what is there. */
  | { kind: 'blender-startup'; file: string; module: string }
  /** Write `rhinomcpLauncher()` to `file`, replacing what is there. */
  | { kind: 'launcher'; file: string }
  /** Apply the AI work settings with the saved mode and kept rows (SPEC 3.11). */
  | { kind: 'ai-settings' }
  | { kind: 'rhino-settings' }
  /** Turn on `keepRunningAfterQuit` in the check's file, only while Paseo is closed (SPEC 3.3). */
  | { kind: 'paseo-settings' }
  /** Nothing to run: tell the user what to do. */
  | { kind: 'manual'; message: string; url?: string };

/** Whose newest installer `download-latest` looks up (SPEC 3.3). */
export type LatestSource =
  | 'node-lts'
  | 'git-for-windows'
  | 'gh'
  | 'paseo'
  | 'node-lts-mac'
  | 'gh-mac'
  | 'paseo-mac';

/** Whose disk image `mac-signed-app` looks up (SPEC 3.12). */
export type SignedRelease = 'slack-mac';

export interface InstallSpec {
  /** One Korean line on how this gets installed. */
  summary: string;
  /** False when the user has to do it (Rhino). */
  automatic: boolean;
  /** Shown before installing when another version of this program was found (SPEC 3.3). */
  warnIfOtherVersion?: string;
  /** Tried in order: a later step is the fallback of the one before. */
  steps: InstallStep[];
  /**
   * After a run reaches this item: a folder holding its program and on no PATH gets appended to the
   * user PATH (SPEC 3.5 step 4). `folder` may hold %NAME% variables and stays that way in the registry.
   */
  pathFolders?: { folder: string; program: string }[];
  /**
   * Said along with `done` after a step ran, while this program runs: it keeps the PATH it started
   * with and has to start again to find this one (SPEC 3.3, Paseo). `image` is the name `tasklist`
   * shows on Windows and the process name `pgrep -x` takes on macOS.
   */
  noteIfRunning?: { image: string; message: string };
}

export interface SetupItem {
  id: string;
  label: string;
  description: string;
  group: SetupGroupId;
  dependsOn: string[];
  check: CheckSpec;
  install: InstallSpec;
  /** `latest`, a series such as `24.x`, an exact version, or null when versions do not apply. */
  pinnedVersion: string | null;
  mayElevate: boolean;
  /**
   * Being there does not put its group in use (SPEC 3.3, Slack app): a program many PCs have, whose
   * group holds a connection that is a choice of its own.
   */
  presenceIsNoChoice?: boolean;
  /** Without it, Windows only. The engine sends the page only the items of its own platform. */
  platforms?: SetupPlatform[];
}

/** What an item is on macOS, where it differs from Windows (SPEC 3.12). */
export type MacVariant = Pick<SetupItem, 'check' | 'install'> &
  Partial<Pick<SetupItem, 'label' | 'description' | 'dependsOn' | 'mayElevate'>>;

export interface SetupCatalog {
  groups: SetupGroup[];
  items: SetupItem[];
}

/**
 * - `installed`: 설치됨.
 * - `missing`: not there (or, with `parts` / `missingPackages`, not complete).
 * - `version-mismatch`: 버전 다름, there but not the pinned version. Auto mode leaves it alone.
 * - `timeout`: a command did not answer in time, so the state is unknown.
 * - `error`: could not be checked, so the state is unknown.
 * - `unsupported`: this platform has no setup feature.
 */
export type CheckStatus =
  | 'installed'
  | 'missing'
  | 'version-mismatch'
  | 'timeout'
  | 'error'
  | 'unsupported';

/** One condition of an item that has several (`env`, `rhino-settings`, `blender-mcp-addon`). */
export interface CheckPart {
  id: string;
  label: string;
  ok: boolean;
}

export interface CheckResult {
  id: string;
  status: CheckStatus;
  /** The version found on this PC, when there is one to report. */
  foundVersion?: string;
  /** The item's pin, repeated so a row can show "found / wanted". */
  pinnedVersion: string | null;
  /** A plain Korean sentence for the user, when the status alone does not explain it. */
  message?: string;
  /** Items of `dependsOn` that are missing, so this one has to wait. */
  waitingFor?: string[];
  /** `pip` items: packages not found. */
  missingPackages?: string[];
  parts?: CheckPart[];
  /** The program was found in a known folder but is not on PATH (SPEC 3.5 step 4). */
  notOnPath?: boolean;
}

export interface CheckReport {
  platform: string;
  /** False where the setup feature does not exist (outside Windows and macOS; macOS has its own items). */
  supported: boolean;
  startedAt: string;
  finishedAt: string;
  /** `registry`: PATH was rebuilt (SPEC 3.5); `inherited`: reading it failed, so it was kept. */
  pathSource: 'registry' | 'inherited' | 'none';
  /** In catalog order. */
  results: CheckResult[];
}

export type SetupMode = 'check' | 'auto';

export interface SetupStateItem {
  status: string;
  version?: string;
  at: string;
}

/** `setup-state.json` (SPEC 3.9). `finishedAt` is absent while a run is still going. */
export interface SetupState {
  version: 1;
  mode: SetupMode;
  finishedAt?: string;
  items: Record<string, SetupStateItem>;
}

export interface AutoOpen {
  /** Open the wizard by itself on start (SPEC 3.1). */
  open: boolean;
  stateFileExists: boolean;
  claudeInstalled: boolean;
}

/** GET /api/v1/setup */
export interface SetupOverview {
  platform: string;
  supported: boolean;
  catalog: SetupCatalog;
  /** The last check since the engine started, or null. Results are not kept across restarts. */
  lastCheck: CheckReport | null;
  /** null when the file is missing or unreadable; `stateFile` says which. */
  state: SetupState | null;
  stateFile: 'missing' | 'ok' | 'corrupt';
  /** Whether an install run is active: its phase is `running` or `waiting` (SPEC 3.4). */
  runActive: boolean;
  autoOpen: AutoOpen;
}

export type RunItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'needs-user';

export interface RunItemProgress {
  id: string;
  status: RunItemStatus;
  /** A plain Korean sentence for the user. */
  message?: string;
  /** Why it failed, for code: `ELEVATION_DECLINED` (SPEC 3.6), `TIMEOUT`, `HASH_MISMATCH`, ... */
  reason?: string;
  foundVersion?: string;
  startedAt?: string;
  finishedAt?: string;
}

/**
 * - `running`: an item is being installed.
 * - `waiting`: stopped on a failed item until skip, retry or cancel.
 * - `finished`, `cancelled`: over; a new run may start.
 */
export type RunPhase = 'running' | 'waiting' | 'finished' | 'cancelled';

/** GET /api/v1/setup/run returns `{ run: RunProgress | null }`. */
export interface RunProgress {
  phase: RunPhase;
  mode: SetupMode;
  /** The current command is being stopped (SPEC 3.4). */
  cancelling: boolean;
  /** In catalog order. */
  items: RunItemProgress[];
  startedAt: string;
  finishedAt?: string;
}

/** POST /api/v1/setup/run */
export interface RunRequest {
  items: string[];
  mode: SetupMode;
  /** MCP items the user confirmed to register again (SPEC 3.3). */
  replace?: string[];
}
