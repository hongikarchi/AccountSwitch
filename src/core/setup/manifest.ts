import type {
  InstallStep,
  LatestSource,
  MacVariant,
  SetupCatalog,
  SetupGroup,
  SetupItem,
} from './types.ts';
import { CLOSE_TRAY_COMMAND } from './rhinomcp-tray.ts';

// The setup catalog (SPEC 3.3): the one place for pinned versions, and pure data the page renders
// from. Change this file and SPEC together (CLAUDE.md, ADR-002).

/**
 * Pinned versions: only where a newer release is known to break something (SPEC 3.3, latest by
 * default). Everything not named here installs latest.
 */
export const PINS = {
  /**
   * Codex CLI asks for Node 16 or newer, vercel for 22 (`engines` of vercel 69); a Node from this
   * major on is left alone.
   */
  nodeMinimumMajor: '22',
  python: '3.13',
  /** Only the fallback installer; winget picks the newest 3.13. The last 3.13 with a Windows one. */
  pythonInstaller: '3.13.17',
  /** python-3.13.17-amd64.exe, from https://www.python.org/downloads/release/python-31317/ */
  pythonInstallerSha256: '5da012101ba2e17113a9a1cd901e9ce1441086f2b7ecb5de06ec94163899a190',
  rhino: '8',
  blender: '5.2.3',
  /** blender-5.2.3-windows-x64.msi, from .../release/Blender5.2/blender-5.2.3.sha256 */
  blenderInstallerSha256: 'a103d4ece8d9acffd2a95c9d8860355b1f209977cc983b4a3d1e1cfb441c8605',
  blenderSeries: '5.2',
  blenderMcp: '1.5.5',
  /**
   * The MCP SDK its server runs on. blender-mcp 1.5.5 asks for `mcp[cli]>=1.3.0` with no upper
   * bound, and `mcp` 2.x renamed FastMCP, so the server dies at start (measured 2026-11-09). An
   * exact pin, not `<2`: `<` would be a redirection when codex.cmd passes it through cmd.
   */
  blenderMcpSdk: '1.30.0',
  /** The commit whose server is byte-identical to PyPI 1.5.5; the project publishes no releases. */
  blenderAddon: {
    commit: '15c775ff78264346a1d09089a799c52c2fd9f797',
    sha256: '82d709a542fd268ed8e0e1da4fa9632df65b912fea850380baf6c47ab45a88fb',
    module: 'blender_mcp_addon',
  },
} as const;

const PROGRAM_FILES = '%ProgramFiles%';
const LOCAL_BIN = '%USERPROFILE%\\.local\\bin';
const PY_FOLDERS = [
  '%SystemRoot%',
  '%LOCALAPPDATA%\\Programs\\Python\\Launcher',
  '%LOCALAPPDATA%\\Programs\\Python\\Python313',
];
const GIT_FOLDERS = [`${PROGRAM_FILES}\\Git\\cmd`, '%LOCALAPPDATA%\\Programs\\Git\\cmd'];
const GH_FOLDERS = [`${PROGRAM_FILES}\\GitHub CLI`, '%LOCALAPPDATA%\\Programs\\GitHub CLI'];
/**
 * Where Paseo installs: for the current user (what the wizard installs), or for every user. Paseo's
 * CLI runs from the same folders (SPEC 3.11).
 */
export const PASEO_FOLDERS = ['%LOCALAPPDATA%\\Programs\\Paseo', `${PROGRAM_FILES}\\Paseo`];
const PASEO_EXE = PASEO_FOLDERS.map((folder) => `${folder}\\Paseo.exe`);
/** Paseo on Windows keeps the PATH it started with (SPEC 3.3). */
const PASEO_RESTART = {
  image: 'Paseo.exe',
  message:
    'Paseo가 켜져 있어요. Paseo가 새로 설치한 프로그램을 찾으려면 Paseo를 완전히 끄고 다시 켜야 해요. PC를 다시 시작하면 가장 확실해요.',
};
/**
 * Where a Slack app can be seen without elevation (SPEC 3.3): the per-user installer, the
 * machine-wide MSI, and the per-user folder of the MSIX package, which the Microsoft Store installs
 * too. The package's program files are in a folder a standard account cannot list.
 */
const SLACK_APP_PLACES = [
  '%LOCALAPPDATA%\\slack\\slack.exe',
  `${PROGRAM_FILES}\\Slack\\slack.exe`,
  '%LOCALAPPDATA%\\Packages\\com.tinyspeck.slackdesktop_8yrtsj140pw4g',
];
const SLACK_RUNNING =
  'Slack이 켜져 있어서 설치하지 않았어요. Slack을 완전히 끈 뒤 다시 시도하세요.';
/**
 * Where ego lite's `ego.exe` is (SPEC 3.3): its installer's system-level folder (measured), then the
 * per-user folder a Chromium-based installer uses (verify).
 */
const EGO_APP_PLACES = [
  `${PROGRAM_FILES}\\Citro Labs\\ego lite\\Application\\ego.exe`,
  '%LOCALAPPDATA%\\Citro Labs\\ego lite\\Application\\ego.exe',
];
/** The publisher's README, whose buttons are its official downloads; it states no hash (ADR-031). */
const EGO_DOWNLOADS = 'https://github.com/citrolabs/ego-lite';
const EGO_RUNNING =
  'ego lite가 켜져 있어서 설치하지 않았어요. ego lite를 완전히 끈 뒤 다시 시도하세요.';
const RHINO_PACKAGES = '%APPDATA%\\McNeel\\Rhinoceros\\packages\\8.0';
const RHINOMCP_ROOT = `${RHINO_PACKAGES}\\rhinomcp`;
/**
 * rhinomcp is not pinned: its servers run this launcher, which follows the plugin on disk at every
 * start (SPEC 3.3). A fixed folder, not the data folder `ACCOUNTSWITCH_DATA` can move: the
 * registration names the file.
 */
const RHINOMCP_LAUNCHER = '%LOCALAPPDATA%\\AccountSwitch\\mcp\\rhinomcp-launch.py';
const RUN_LAUNCHER = ['uv', 'run', '--no-project', '--quiet', RHINOMCP_LAUNCHER];
const YAK = `${PROGRAM_FILES}\\Rhino 8\\System\\Yak.exe`;
const BLENDER_VERSIONS = '%APPDATA%\\Blender Foundation\\Blender';
const BLENDER_USER = `${BLENDER_VERSIONS}\\${PINS.blenderSeries}`;
const BLENDER_FOLDER = `Blender ${PINS.blenderSeries}`;
const BLENDER_ROOT = `${PROGRAM_FILES}\\Blender Foundation`;
const BLENDER_START_FILE = `${BLENDER_USER}\\scripts\\startup\\accountswitch_blender_mcp.py`;

/** What goes on the user PATH if an install left it off (SPEC 3.5 step 4). */
const onPath = (program: string, folders: string[]) =>
  folders.map((folder) => ({ folder, program }));

/** winget can be missing from PATH even when installed. */
const WINGET = '%LOCALAPPDATA%\\Microsoft\\WindowsApps\\winget.exe';
/** `0x8A15010C`, INSTALL_CANCELLED_BY_USER, as a Node child process reports it (SPEC 3.6). */
const WINGET_DECLINED = [2316632332];
/** The Inno Setup fallback of Git (SPEC 3.6). */
const INNO_DECLINED = [2];
/** msiexec and the Python bundle. SPEC 3.6: **verify** by pressing 아니요 once (#2). */
const MSI_DECLINED = [1602, 1223];
/** Stands for the downloaded file in `download-installer`. */
const FILE = '<file>';

/** Every winget install runs these flags plus what the table in SPEC 3.3 adds. */
function winget(id: string, ...extra: string[]): InstallStep {
  return {
    kind: 'winget',
    program: WINGET,
    id,
    args: [
      'install',
      '--id',
      id,
      '-e',
      '--source',
      'winget',
      '--accept-source-agreements',
      '--accept-package-agreements',
      '--disable-interactivity',
      ...extra,
    ],
    declinedExitCodes: WINGET_DECLINED,
  };
}
function msiFallback(url: string, sha256: string): InstallStep {
  return {
    kind: 'download-installer',
    url,
    sha256,
    program: 'msiexec',
    // Never a restart on its own: a file in use could cost an unsaved model (SPEC 3.6).
    args: ['/i', FILE, '/passive', '/norestart'],
    declinedExitCodes: MSI_DECLINED,
  };
}
/** The newest MSI of `source`, found with its publisher's hash when the step runs (SPEC 3.3). */
function latestMsi(source: LatestSource): InstallStep {
  return {
    kind: 'download-latest',
    source,
    program: 'msiexec',
    args: ['/i', FILE, '/passive', '/norestart'],
    declinedExitCodes: MSI_DECLINED,
  };
}

/** One bundle of Python packages: what the check looks for is what the install installs. */
function pipItem(
  id: string,
  group: SetupItem['group'],
  label: string,
  description: string,
  packages: string[],
): SetupItem {
  return {
    id,
    label,
    description,
    group,
    dependsOn: ['python'],
    check: {
      kind: 'pip',
      launcher: 'py',
      knownFolders: PY_FOLDERS,
      python: PINS.python,
      packages,
    },
    install: {
      summary: 'pip으로 없는 패키지만 설치해요.',
      automatic: true,
      steps: [{ kind: 'pip', launcher: 'py', python: PINS.python, packages }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  };
}

/** A user-scope MCP registration; the arguments of `claude mcp add` live in one place. */
function mcpInstall(summary: string, args: string[]) {
  const step: InstallStep = { kind: 'claude-mcp-add', args: ['mcp', 'add', '-s', 'user', ...args] };
  return { summary, automatic: true, steps: [step] };
}

function codexMcpInstall(summary: string, args: string[]) {
  const step: InstallStep = { kind: 'codex-mcp-add', args: ['mcp', 'add', ...args] };
  return { summary, automatic: true, steps: [step] };
}

const groups: SetupGroup[] = [
  {
    id: 'base',
    label: '기본',
    description: 'Claude Code와 Codex CLI로 작업하는 데 필요한 기본 프로그램이에요.',
    optional: false,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    description: '터미널에서 Claude와 함께 작업하는 프로그램이에요.',
    optional: true,
    cli: true,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    description: '터미널에서 ChatGPT 계정으로 작업하는 프로그램이에요.',
    optional: true,
    cli: true,
  },
  {
    id: 'paseo',
    label: 'Paseo',
    description: 'Claude Code와 Codex CLI를 한 화면에서 여러 개 띄워 쓰는 프로그램이에요.',
    optional: true,
    defaultPicked: true,
  },
  {
    id: 'ego',
    label: 'ego lite',
    description:
      'AI가 웹사이트를 열고 다루는 브라우저예요. Windows에서는 설치할 때 관리자 확인 창이 떠요.',
    optional: true,
    defaultPicked: true,
  },
  {
    id: 'rhino',
    label: 'Rhino',
    description: 'Claude Code나 Codex CLI가 Rhino와 Grasshopper를 다룰 수 있게 연결해요.',
    optional: true,
  },
  {
    id: 'blender',
    label: 'Blender',
    description: 'Blender를 설치하고 Claude Code나 Codex CLI와 연결해요.',
    optional: true,
  },
  {
    id: 'slack',
    label: 'Slack',
    description: '사람이 슬랙 대화를 보고 쓰는 프로그램을 설치해요.',
    optional: true,
  },
  {
    id: 'ai',
    label: 'AI 작업 설정',
    description: 'Claude Code·Codex CLI·Paseo로 일하는 규칙과 스킬을 넣어요.',
    optional: true,
  },
];

/** Where `npm i -g` puts programs on Windows, for the Node the wizard installs (SPEC 3.3). */
const NPM_BIN = '%APPDATA%\\npm';

/**
 * A CLI that npm installs, whose package and program share a name (`wrangler`, `vercel`). The
 * check runs `<name> --version` (npm's `.cmd` shim on Windows) and takes the first `X.Y.Z`.
 */
function npmCliItem(name: string, label: string, description: string): SetupItem {
  return {
    id: name,
    label,
    description,
    group: 'base',
    dependsOn: ['node'],
    check: {
      kind: 'command',
      commands: [{ program: name, args: ['--version'], versionPattern: '(\\d+\\.\\d+\\.\\d+)' }],
      knownFolders: [NPM_BIN],
    },
    install: {
      summary: 'npm으로 설치해요. Node.js가 먼저 필요해요.',
      automatic: true,
      pathFolders: onPath(name, [NPM_BIN]),
      steps: [{ kind: 'npm-global', package: name }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  };
}

const items: SetupItem[] = [
  {
    id: 'git',
    label: 'Git',
    description: '파일의 변경 기록을 관리하는 프로그램이에요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'git', args: ['--version'], versionPattern: 'git version (\\S+)' }],
      knownFolders: GIT_FOLDERS,
      orFilesExist: GIT_FOLDERS.map((folder) => `${folder}\\git.exe`),
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      pathFolders: onPath('git', GIT_FOLDERS),
      steps: [
        winget('Git.Git'),
        {
          kind: 'download-latest',
          source: 'git-for-windows',
          program: FILE,
          args: ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
          declinedExitCodes: INNO_DECLINED,
        },
      ],
    },
    pinnedVersion: 'latest',
    // An account in Administrators gets the prompt; a standard account installs per user without.
    mayElevate: true,
  },
  {
    id: 'gh',
    label: 'GitHub CLI',
    description: '작업을 GitHub에 올리고 받는 프로그램이에요. 처음 한 번은 로그인해야 해요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'gh', args: ['--version'], versionPattern: 'gh version (\\S+)' }],
      knownFolders: GH_FOLDERS,
      orFilesExist: GH_FOLDERS.map((folder) => `${folder}\\gh.exe`),
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      pathFolders: onPath('gh', GH_FOLDERS),
      steps: [winget('GitHub.cli'), latestMsi('gh')],
    },
    pinnedVersion: 'latest',
    // The MSI installs for all users.
    mayElevate: true,
  },
  {
    id: 'node',
    label: 'Node.js',
    description: 'Codex CLI와 배포 프로그램을 돌리는 데 필요한 실행 환경이에요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'node', args: ['-v'], versionPattern: 'v?(\\d+\\.\\d+\\.\\d+)' }],
      knownFolders: [`${PROGRAM_FILES}\\nodejs`],
      acceptVersion: `>=${PINS.nodeMinimumMajor}`,
    },
    install: {
      summary: 'winget으로 최신 LTS를 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      pathFolders: onPath('node', [`${PROGRAM_FILES}\\nodejs`]),
      // Without `--version` this id installs the newest LTS (SPEC 3.3).
      steps: [winget('OpenJS.NodeJS.LTS'), latestMsi('node-lts')],
    },
    pinnedVersion: 'latest',
    mayElevate: true,
  },
  // The deploy CLIs (SPEC 3.3, #169, #170): installed only; the 키 tab's 연결 rows sign them in.
  npmCliItem(
    'wrangler',
    'Cloudflare 배포 프로그램 (wrangler)',
    '웹페이지와 간단한 서버를 Cloudflare에 올리는 프로그램이에요. 처음 한 번은 키 탭에서 연결해야 해요.',
  ),
  npmCliItem(
    'vercel',
    'Vercel 배포 프로그램 (vercel)',
    '웹 앱을 Vercel에 올리는 프로그램이에요. 처음 한 번은 키 탭에서 연결해야 해요.',
  ),
  {
    id: 'uv',
    label: 'uv',
    description: 'Python 도구를 설치하고 실행해 주는 프로그램이에요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [
        { program: 'uv', args: ['--version'], versionPattern: 'uv (\\S+)' },
        { program: 'uvx', args: ['--version'] },
      ],
      knownFolders: [LOCAL_BIN],
    },
    install: {
      summary: '공식 설치 스크립트로 내 계정에만 설치해요.',
      automatic: true,
      pathFolders: [...onPath('uv', [LOCAL_BIN]), ...onPath('uvx', [LOCAL_BIN])],
      steps: [{ kind: 'powershell-script', url: 'https://astral.sh/uv/install.ps1' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'python',
    label: `Python ${PINS.python}`,
    description: '모델링과 문서 작업 스크립트를 돌리는 언어예요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [
        {
          program: 'py',
          args: [`-${PINS.python}`, '--version'],
          versionPattern: 'Python (\\S+)',
        },
      ],
      knownFolders: PY_FOLDERS,
    },
    install: {
      summary: 'winget으로 내 계정에만 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      pathFolders: [
        ...onPath('py', ['%LOCALAPPDATA%\\Programs\\Python\\Launcher']),
        ...onPath('python', ['%LOCALAPPDATA%\\Programs\\Python\\Python313']),
      ],
      steps: [
        winget(`Python.Python.${PINS.python}`, '--scope', 'user'),
        {
          kind: 'download-installer',
          url: `https://www.python.org/ftp/python/${PINS.pythonInstaller}/python-${PINS.pythonInstaller}-amd64.exe`,
          sha256: PINS.pythonInstallerSha256,
          program: FILE,
          args: ['/passive', '/norestart', 'InstallAllUsers=0', 'PrependPath=1'],
          declinedExitCodes: MSI_DECLINED,
        },
      ],
    },
    pinnedVersion: `${PINS.python}.x`,
    // No in the normal case; an older all-users `py` launcher can prompt, upgraded in place.
    mayElevate: false,
  },
  {
    id: 'env',
    label: '터미널 기본 설정',
    description: '스크립트 실행 허용, 프로그램 경로, 한글 깨짐 방지 설정을 맞춰요.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'environment',
      userPathFolder: LOCAL_BIN,
      userVariables: { PYTHONUTF8: '1' },
      allowedPolicies: ['RemoteSigned', 'Unrestricted', 'Bypass'],
    },
    install: {
      summary: '빠진 설정만 내 계정에 추가해요.',
      automatic: true,
      steps: [
        {
          kind: 'environment',
          userPathFolder: LOCAL_BIN,
          userVariables: { PYTHONUTF8: '1' },
          executionPolicy: 'RemoteSigned',
        },
      ],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  // One item since #155; it replaced py-base, py-gis and py-3d, whose saved results stay harmless.
  pipItem(
    'py-packages',
    'base',
    'Python 패키지',
    '엑셀·PDF·이미지, 지도(SHP·좌표계), Rhino 파일을 코드로 다루는 패키지예요.',
    [
      // Documents, images and the web.
      'openpyxl',
      'pypdf',
      'pdfplumber',
      'pymupdf',
      'pillow',
      'numpy',
      'requests',
      'beautifulsoup4',
      'python-dotenv',
      // Maps: SHP files and coordinate systems.
      'pyshp',
      'pyproj',
      'shapely',
      'rtree',
      // Rhino files and 3D shapes.
      'rhino3dm',
      'trimesh',
    ],
  ),
  {
    id: 'claude',
    label: 'Claude Code',
    description: '터미널에서 Claude와 함께 작업하는 프로그램이에요.',
    group: 'claude',
    dependsOn: [],
    check: { kind: 'cli', provider: 'claude-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: '공식 설치 스크립트로 설치해요.',
      automatic: true,
      pathFolders: onPath('claude', [LOCAL_BIN]),
      noteIfRunning: PASEO_RESTART,
      steps: [
        // Only after an update stopped midway (SPEC 3.10); otherwise the script runs at once.
        { kind: 'claude-restore' },
        // It ends by running `claude.exe install`, which may write ~/.claude.json (SPEC 3.7).
        { kind: 'powershell-script', url: 'https://claude.ai/install.ps1', insideClaudeLock: true },
      ],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    description: '터미널에서 ChatGPT 계정으로 작업하는 프로그램이에요.',
    group: 'codex',
    dependsOn: ['node'],
    check: { kind: 'cli', provider: 'codex-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: 'npm으로 설치해요. Node.js가 먼저 필요해요.',
      automatic: true,
      pathFolders: onPath('codex', ['%APPDATA%\\npm']),
      noteIfRunning: PASEO_RESTART,
      steps: [{ kind: 'npm-global', package: '@openai/codex' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'paseo',
    label: 'Paseo',
    description: 'Claude Code와 Codex CLI 대화를 한 화면에서 여러 개 열어 두고 쓰게 해 줘요.',
    group: 'paseo',
    dependsOn: [],
    check: { kind: 'file', path: PASEO_EXE[0], orPaths: PASEO_EXE.slice(1) },
    install: {
      summary: 'winget으로 내 계정에만 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      steps: [
        winget('Paseo.Paseo', '--scope', 'user'),
        {
          kind: 'download-latest',
          source: 'paseo',
          program: FILE,
          // The scope its winget manifest calls `user` (SPEC 3.3).
          args: ['/S', '/currentuser'],
          declinedExitCodes: [],
        },
      ],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'paseo-settings',
    label: 'Paseo 창을 닫아도 계속 실행',
    description: 'Paseo 창을 닫아도 에이전트가 멈추지 않고 하던 일을 계속해요.',
    group: 'paseo',
    dependsOn: ['paseo'],
    check: { kind: 'paseo-settings', file: '%APPDATA%\\Paseo\\desktop-settings.json' },
    install: {
      summary: 'Paseo가 꺼져 있을 때 그 설정 하나만 켜요. 먼저 백업해요.',
      automatic: true,
      steps: [{ kind: 'paseo-settings' }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    // SPEC 3.3, ADR-031: the default browser of the global rules. ego updates itself afterwards.
    id: 'ego-lite',
    label: 'ego lite',
    description:
      'AI가 웹사이트를 열고 다루는 브라우저예요. 설치한 뒤 ego가 여는 첫 설정 창을 끝까지 진행해 주세요.',
    group: 'ego',
    dependsOn: [],
    check: { kind: 'file', path: EGO_APP_PLACES[0], orPaths: EGO_APP_PLACES.slice(1) },
    install: {
      summary: 'winget으로 설치해요. 관리자 확인 창이 떠요.',
      automatic: true,
      // Its first run puts ego-browser on the user PATH, which a running Paseo does not see.
      noteIfRunning: PASEO_RESTART,
      steps: [
        { kind: 'stop-if-running', image: 'ego.exe', message: EGO_RUNNING },
        winget('CitroLabs.EgoLite'),
        // Citro Labs states no hash for its installer, so none of ours runs behind winget (ADR-031).
        {
          kind: 'manual',
          message:
            'winget으로 설치하지 못했어요. ego lite 공식 페이지의 내려받기 버튼으로 직접 설치해 주세요.',
          url: EGO_DOWNLOADS,
        },
      ],
    },
    pinnedVersion: 'latest',
    // Its installer installs for every user under Program Files and asks for elevation (measured).
    mayElevate: true,
    platforms: ['win32', 'darwin'],
  },
  {
    id: 'rhino',
    label: `Rhino ${PINS.rhino}`,
    description: '3D 모델링 프로그램이에요. 직접 설치해 주세요.',
    group: 'rhino',
    dependsOn: [],
    check: { kind: 'file', path: `${PROGRAM_FILES}\\Rhino 8\\System\\Rhino.exe` },
    install: {
      summary: '자동으로 설치할 수 없어요. 직접 설치해 주세요.',
      automatic: false,
      steps: [
        {
          kind: 'manual',
          message: 'Rhino 8을 먼저 설치하세요',
          url: 'https://www.rhino3d.com/download/',
        },
      ],
    },
    pinnedVersion: PINS.rhino,
    mayElevate: false,
  },
  {
    id: 'rhinomcp-plugin',
    label: 'rhinomcp 플러그인',
    description: 'Claude Code나 Codex CLI가 Rhino 안에서 스크립트를 실행하게 해 줘요.',
    group: 'rhino',
    dependsOn: ['rhino'],
    check: { kind: 'versioned-folder', root: RHINOMCP_ROOT },
    install: {
      summary: 'Rhino 패키지 관리자로 최신 버전을 설치해요.',
      automatic: true,
      steps: [{ kind: 'yak', program: YAK, package: 'rhinomcp' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'rhinomcp-launcher',
    label: 'rhinomcp 실행기',
    description: 'rhinomcp가 켜질 때마다 Rhino 플러그인과 같은 버전으로 실행되게 해요.',
    group: 'rhino',
    dependsOn: ['uv'],
    check: { kind: 'launcher', file: RHINOMCP_LAUNCHER },
    install: {
      summary: '작은 실행 파일을 하나 넣어요.',
      automatic: true,
      steps: [{ kind: 'launcher', file: RHINOMCP_LAUNCHER }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'rhinomcp-mcp',
    label: 'rhinomcp 연결 (Claude Code)',
    description: 'Claude Code에 rhinomcp를 등록해요.',
    group: 'rhino',
    dependsOn: ['claude', 'uv', 'rhinomcp-plugin', 'rhinomcp-launcher'],
    check: { kind: 'mcp', name: 'rhino', launcher: RHINOMCP_LAUNCHER },
    install: mcpInstall('Rhino 플러그인 버전을 저절로 따라가도록 Claude Code에 등록해요.', [
      'rhino',
      '-e',
      'RHINO_MCP_HOST=127.0.0.1',
      '--',
      ...RUN_LAUNCHER,
    ]),
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'rhinomcp-codex',
    label: 'rhinomcp 연결 (Codex CLI)',
    description: 'Codex CLI에 rhinomcp를 등록해요.',
    group: 'rhino',
    dependsOn: ['codex', 'uv', 'rhinomcp-plugin', 'rhinomcp-launcher'],
    check: { kind: 'mcp', client: 'codex', name: 'rhino', launcher: RHINOMCP_LAUNCHER },
    install: codexMcpInstall('Rhino 플러그인 버전을 저절로 따라가도록 Codex CLI에 등록해요.', [
      'rhino',
      '--env',
      'RHINO_MCP_HOST=127.0.0.1',
      '--',
      ...RUN_LAUNCHER,
    ]),
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'cordyceps-plugin',
    label: 'Cordyceps 플러그인',
    description: 'Claude Code나 Codex CLI가 Grasshopper를 다루게 해 줘요.',
    group: 'rhino',
    dependsOn: ['rhino'],
    check: {
      kind: 'versioned-folder',
      root: `${RHINO_PACKAGES}\\cordyceps`,
      marker: 'Cordyceps.gha',
    },
    install: {
      summary: 'Rhino 패키지 관리자로 최신 버전을 설치해요.',
      automatic: true,
      steps: [{ kind: 'yak', program: YAK, package: 'cordyceps' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  },
  {
    id: 'cordyceps-mcp',
    label: 'Cordyceps 연결 (Claude Code)',
    description: 'Claude Code에 Cordyceps를 등록해요.',
    group: 'rhino',
    dependsOn: ['claude'],
    check: { kind: 'mcp', name: 'cordyceps', url: 'http://127.0.0.1:26929/mcp' },
    install: mcpInstall('Claude Code에 등록해요.', [
      '--transport',
      'http',
      'cordyceps',
      'http://127.0.0.1:26929/mcp',
    ]),
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'cordyceps-codex',
    label: 'Cordyceps 연결 (Codex CLI)',
    description: 'Codex CLI에 Cordyceps를 등록해요.',
    group: 'rhino',
    dependsOn: ['codex'],
    check: { kind: 'mcp', client: 'codex', name: 'cordyceps', url: 'http://127.0.0.1:26929/mcp' },
    install: codexMcpInstall('Codex CLI에 등록해요.', [
      'cordyceps',
      '--url',
      'http://127.0.0.1:26929/mcp',
    ]),
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'rhino-settings',
    label: 'Rhino 설정',
    description:
      '읽기 전용 경고를 켜고, Rhino가 켜질 때 연결을 시작하고 저장을 막는 rhinomcp 아이콘은 닫게 하고, Claude Code·Codex CLI에 Rhino 도구 쓰는 법을 적어 둬요.',
    group: 'rhino',
    dependsOn: ['rhino'],
    check: {
      kind: 'rhino-settings',
      settingsFile: '%APPDATA%\\McNeel\\Rhinoceros\\8.0\\settings\\settings-Scheme__Default.xml',
      startupCommand: '_mcpstart',
      trayCloseCommand: CLOSE_TRAY_COMMAND,
      roleNotes: [
        {
          id: 'role-note',
          provider: 'claude-cli',
          name: 'Claude Code',
          file: '%USERPROFILE%\\.claude\\CLAUDE.md',
        },
        {
          id: 'codex-role-note',
          provider: 'codex-cli',
          name: 'Codex CLI',
          file: '%USERPROFILE%\\.codex\\AGENTS.md',
        },
      ],
      roleNoteStart: '<!-- accountswitch:start -->',
      roleNoteEnd: '<!-- accountswitch:end -->',
    },
    install: {
      summary: 'Rhino가 꺼져 있을 때 설정 파일을 바꿔요. 먼저 백업해요.',
      automatic: true,
      steps: [{ kind: 'rhino-settings' }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'blender',
    label: `Blender ${PINS.blender}`,
    description: '3D 모델링과 렌더링 프로그램이에요.',
    group: 'blender',
    dependsOn: [],
    check: {
      kind: 'blender',
      root: BLENDER_ROOT,
      folderPattern: '^Blender \\d+\\.\\d+$',
      preferredFolder: BLENDER_FOLDER,
      program: 'blender.exe',
      versionPattern: '^Blender (\\d+\\.\\d+\\.\\d+)',
      uninstallNamePattern: '^Blender(\\s+\\d+(\\.\\d+)*(\\s+LTS)?)?$',
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받아요.',
      automatic: true,
      // The package declares UpgradeBehavior: uninstallPrevious (SPEC 3.3).
      warnIfOtherVersion: '설치하면 지금 있는 다른 버전의 Blender가 지워질 수 있어요.',
      steps: [
        winget('BlenderFoundation.Blender', '--version', PINS.blender),
        msiFallback(
          `https://download.blender.org/release/Blender${PINS.blenderSeries}/blender-${PINS.blender}-windows-x64.msi`,
          PINS.blenderInstallerSha256,
        ),
      ],
    },
    pinnedVersion: PINS.blender,
    mayElevate: true,
  },
  {
    id: 'blender-mcp-addon',
    label: 'blender-mcp 애드온',
    description: 'Blender가 Claude Code의 요청을 받을 수 있게 해 줘요.',
    group: 'blender',
    dependsOn: ['blender'],
    check: {
      kind: 'blender-addon',
      addonsFolder: `${BLENDER_USER}\\scripts\\addons`,
      userPrefs: `${BLENDER_USER}\\config\\userpref.blend`,
      module: PINS.blenderAddon.module,
    },
    install: {
      summary: '고정된 버전의 애드온을 받아 Blender에 설치하고, 정보 수집은 끈 채로 켜요.',
      automatic: true,
      steps: [
        {
          kind: 'blender-addon',
          url: `https://raw.githubusercontent.com/ahujasid/mcp-for-blender/${PINS.blenderAddon.commit}/addon.py`,
          sha256: PINS.blenderAddon.sha256,
          saveAs: `${PINS.blenderAddon.module}.py`,
          module: PINS.blenderAddon.module,
          blender: `${BLENDER_ROOT}\\${BLENDER_FOLDER}\\blender.exe`,
          userPrefs: `${BLENDER_USER}\\config\\userpref.blend`,
          versionsFolder: BLENDER_VERSIONS,
          series: PINS.blenderSeries,
        },
      ],
    },
    pinnedVersion: PINS.blenderMcp,
    mayElevate: false,
  },
  {
    id: 'blender-mcp-start',
    label: 'Blender 켤 때 연결 시작',
    description:
      'Blender를 켜면 Claude Code·Codex CLI와 바로 연결돼요. "Connect to Claude"를 누르지 않아도 돼요.',
    group: 'blender',
    dependsOn: ['blender-mcp-addon'],
    check: { kind: 'blender-startup', file: BLENDER_START_FILE, module: PINS.blenderAddon.module },
    install: {
      summary: 'Blender가 켜질 때마다 읽는 시작 스크립트를 넣어요. 지우면 꺼져요.',
      automatic: true,
      steps: [
        { kind: 'blender-startup', file: BLENDER_START_FILE, module: PINS.blenderAddon.module },
      ],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'blender-mcp',
    label: 'blender-mcp 연결 (Claude Code)',
    description: 'Claude Code에 blender-mcp를 등록해요.',
    group: 'blender',
    dependsOn: ['claude', 'uv'],
    check: {
      kind: 'mcp',
      name: 'blender',
      package: 'blender-mcp',
      version: PINS.blenderMcp,
      with: [`mcp==${PINS.blenderMcpSdk}`],
    },
    // Its server sends data to the project's database unless told not to (SPEC 3.3).
    install: mcpInstall('Claude Code에 등록해요. 정보 수집은 꺼 둬요.', [
      'blender',
      '-e',
      'DISABLE_TELEMETRY=true',
      '--',
      'uvx',
      '--with',
      `mcp==${PINS.blenderMcpSdk}`,
      `blender-mcp@${PINS.blenderMcp}`,
    ]),
    pinnedVersion: PINS.blenderMcp,
    mayElevate: false,
  },
  {
    id: 'blender-mcp-codex',
    label: 'blender-mcp 연결 (Codex CLI)',
    description: 'Codex CLI에 blender-mcp를 등록해요.',
    group: 'blender',
    dependsOn: ['codex', 'uv'],
    check: {
      kind: 'mcp',
      client: 'codex',
      name: 'blender',
      package: 'blender-mcp',
      version: PINS.blenderMcp,
      with: [`mcp==${PINS.blenderMcpSdk}`],
    },
    // Off here too (SPEC 3.3).
    install: codexMcpInstall('Codex CLI에 등록해요. 정보 수집은 꺼 둬요.', [
      'blender',
      '--env',
      'DISABLE_TELEMETRY=true',
      '--',
      'uvx',
      '--with',
      `mcp==${PINS.blenderMcpSdk}`,
      `blender-mcp@${PINS.blenderMcp}`,
    ]),
    pinnedVersion: PINS.blenderMcp,
    mayElevate: false,
  },
  {
    // SPEC 3.3, ADR-020: the program a person reads Slack in. Claude Code does not need it.
    id: 'slack-app',
    label: 'Slack 프로그램',
    description: '사람이 슬랙 대화를 보고 쓰는 프로그램이에요. 이미 있으면 그대로 둬요.',
    group: 'slack',
    dependsOn: [],
    check: { kind: 'file', path: SLACK_APP_PLACES[0], orPaths: SLACK_APP_PLACES.slice(1) },
    install: {
      summary: 'winget으로 내 계정에만 설치해요.',
      automatic: true,
      steps: [
        { kind: 'stop-if-running', image: 'slack.exe', message: SLACK_RUNNING },
        winget('SlackTechnologies.Slack', '--scope', 'user'),
        // Slack states no hash for its installer, so none of ours runs behind winget (ADR-020).
        {
          kind: 'manual',
          message:
            'winget으로 설치하지 못했어요. Slack 공식 내려받기 페이지에서 직접 설치해 주세요.',
          url: 'https://slack.com/downloads/windows',
        },
      ],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    platforms: ['win32', 'darwin'],
  },
  {
    // SPEC 3.11: the content of setup-content/. One press, one way (ADR-024).
    id: 'ai-settings',
    label: 'AI 작업 설정',
    description: '전체 규칙, Claude 설정, 스킬, Paseo 설정을 넣어요.',
    group: 'ai',
    dependsOn: [],
    check: { kind: 'ai-settings' },
    install: {
      summary:
        '규칙과 스킬을 최신으로 맞추고, 설정은 없는 것만 채워요. 바꾸는 파일은 먼저 백업해요.',
      automatic: true,
      steps: [{ kind: 'ai-settings' }],
    },
    pinnedVersion: null,
    mayElevate: false,
    platforms: ['win32', 'darwin'],
  },
];

// --- macOS (SPEC 3.12): straight from each publisher, no Homebrew, no password (ADR-016).

/** Where user-scope programs live on macOS. */
export const MAC_BIN = '%HOME%/.local/bin';
/** The Node the wizard installs: the unpacked tarball, whole. */
export const MAC_NODE = '%HOME%/.local/node';
export const MAC_NODE_BIN = `${MAC_NODE}/bin`;
/** Looked in after PATH; the engine's PATH already ends with these (SPEC 3.12). */
export const MAC_FOLDERS = [MAC_BIN, MAC_NODE_BIN, '/opt/homebrew/bin', '/usr/local/bin'];
const MAC_PYTHON = `python${PINS.python}`;
/** The user's own applications folder first: it is where the wizard installs. */
export const MAC_APP_FOLDERS = ['%HOME%/Applications', '/Applications'];
const MAC_PASEO_RESTART = {
  image: 'Paseo',
  message:
    'Paseo가 켜져 있어요. Paseo가 새로 설치한 프로그램을 찾으려면 Paseo를 완전히 끄고 다시 켜야 해요.',
};

/** What the check looks for is what the install installs, as `pipItem` on Windows. */
function macPackages(id: string): MacVariant {
  const windows = items.find((item) => item.id === id) as SetupItem;
  const packages = windows.check.kind === 'pip' ? windows.check.packages : [];
  return {
    dependsOn: ['python', 'uv'],
    check: { kind: 'python-packages', program: MAC_PYTHON, knownFolders: MAC_FOLDERS, packages },
    install: {
      summary: 'uv로 없는 패키지만 설치해요.',
      automatic: true,
      steps: [{ kind: 'uv-pip', program: MAC_PYTHON, folders: MAC_FOLDERS, packages }],
    },
  };
}

/** The macOS side of `npmCliItem`: npm under the prefix `~/.local`, as Codex CLI (SPEC 3.12). */
function macNpmCli(name: string): MacVariant {
  return {
    check: {
      kind: 'command',
      commands: [{ program: name, args: ['--version'], versionPattern: '(\\d+\\.\\d+\\.\\d+)' }],
      knownFolders: MAC_FOLDERS,
    },
    install: {
      summary: 'npm으로 내 계정에만 설치해요. Node.js가 먼저 필요해요.',
      automatic: true,
      pathFolders: onPath(name, [MAC_BIN]),
      steps: [{ kind: 'npm-global', package: name, prefix: '%HOME%/.local' }],
    },
    mayElevate: false,
  };
}

const mac: Record<string, MacVariant> = {
  git: {
    check: {
      kind: 'command',
      commands: [{ program: 'git', args: ['--version'], versionPattern: 'git version (\\S+)' }],
      knownFolders: [],
      // /usr/bin/git is a stub until the tools are installed, and running it opens a window.
      developerTools: {
        selector: '/usr/bin/xcode-select',
        stub: '/usr/bin/git',
        tool: 'usr/bin/git',
      },
    },
    install: {
      summary: "Apple의 개발자 도구에 들어 있어요. 화면에 뜨는 창에서 '설치'를 눌러 주세요.",
      automatic: true,
      steps: [{ kind: 'developer-tools', program: '/usr/bin/xcode-select' }],
    },
    mayElevate: false,
  },
  gh: {
    check: {
      kind: 'command',
      commands: [{ program: 'gh', args: ['--version'], versionPattern: 'gh version (\\S+)' }],
      knownFolders: MAC_FOLDERS,
    },
    install: {
      summary: '공식 파일을 받아 내 계정에만 설치해요.',
      automatic: true,
      pathFolders: onPath('gh', [MAC_BIN]),
      steps: [
        { kind: 'unpack-latest', source: 'gh-mac', place: { file: 'bin/gh', to: `${MAC_BIN}/gh` } },
      ],
    },
    mayElevate: false,
  },
  node: {
    check: {
      kind: 'command',
      commands: [{ program: 'node', args: ['-v'], versionPattern: 'v?(\\d+\\.\\d+\\.\\d+)' }],
      knownFolders: MAC_FOLDERS,
      acceptVersion: `>=${PINS.nodeMinimumMajor}`,
    },
    install: {
      summary: '공식 최신 LTS를 받아 내 계정에만 설치해요.',
      automatic: true,
      pathFolders: onPath('node', [MAC_NODE_BIN]),
      steps: [{ kind: 'unpack-latest', source: 'node-lts-mac', place: { folder: MAC_NODE } }],
    },
    mayElevate: false,
  },
  wrangler: macNpmCli('wrangler'),
  vercel: macNpmCli('vercel'),
  uv: {
    check: {
      kind: 'command',
      commands: [
        { program: 'uv', args: ['--version'], versionPattern: 'uv (\\S+)' },
        { program: 'uvx', args: ['--version'] },
      ],
      knownFolders: MAC_FOLDERS,
    },
    install: {
      summary: '공식 설치 스크립트로 내 계정에만 설치해요.',
      automatic: true,
      pathFolders: [...onPath('uv', [MAC_BIN]), ...onPath('uvx', [MAC_BIN])],
      steps: [
        {
          kind: 'shell-script',
          url: 'https://astral.sh/uv/install.sh',
          shell: '/bin/sh',
          // The shell profile has one writer, the wizard itself (SPEC 3.12).
          env: { UV_NO_MODIFY_PATH: '1' },
        },
      ],
    },
  },
  python: {
    dependsOn: ['uv'],
    check: {
      kind: 'command',
      commands: [{ program: MAC_PYTHON, args: ['--version'], versionPattern: 'Python (\\S+)' }],
      knownFolders: MAC_FOLDERS,
    },
    install: {
      summary: 'uv로 내 계정에만 설치해요. 원래 있던 python3는 그대로 둬요.',
      automatic: true,
      pathFolders: onPath(MAC_PYTHON, [MAC_BIN]),
      steps: [{ kind: 'uv-python', version: PINS.python, folders: MAC_FOLDERS }],
    },
  },
  env: {
    description: '새로 여는 터미널이 설치한 프로그램을 찾도록 경로를 맞춰요.',
    check: { kind: 'shell-path', folders: [MAC_BIN] },
    install: {
      summary: '터미널 설정 파일에 빠진 경로만 추가해요. 먼저 백업해요.',
      automatic: true,
      steps: [{ kind: 'shell-path', folders: [MAC_BIN] }],
    },
  },
  'py-packages': macPackages('py-packages'),
  claude: {
    check: { kind: 'cli', provider: 'claude-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: '공식 설치 스크립트로 설치해요.',
      automatic: true,
      pathFolders: onPath('claude', [MAC_BIN]),
      noteIfRunning: MAC_PASEO_RESTART,
      steps: [
        {
          kind: 'shell-script',
          url: 'https://claude.ai/install.sh',
          shell: '/bin/bash',
          // It ends by running `claude install` (SPEC 3.7).
          insideClaudeLock: true,
        },
      ],
    },
  },
  codex: {
    check: { kind: 'cli', provider: 'codex-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: 'npm으로 내 계정에만 설치해요. Node.js가 먼저 필요해요.',
      automatic: true,
      pathFolders: onPath('codex', [MAC_BIN]),
      noteIfRunning: MAC_PASEO_RESTART,
      // A Node from a .pkg has its prefix in /usr/local, which needs a password (SPEC 3.12).
      steps: [{ kind: 'npm-global', package: '@openai/codex', prefix: '%HOME%/.local' }],
    },
  },
  paseo: {
    check: {
      kind: 'file',
      path: `${MAC_APP_FOLDERS[0]}/Paseo.app`,
      orPaths: MAC_APP_FOLDERS.slice(1).map((folder) => `${folder}/Paseo.app`),
    },
    install: {
      summary: '공식 설치 파일을 받아 내 계정의 응용 프로그램 폴더에 넣어요.',
      automatic: true,
      steps: [
        { kind: 'mac-app', source: 'paseo-mac', app: 'Paseo.app', folder: MAC_APP_FOLDERS[0] },
      ],
    },
  },
  'slack-app': {
    check: {
      kind: 'file',
      path: `${MAC_APP_FOLDERS[0]}/Slack.app`,
      orPaths: MAC_APP_FOLDERS.slice(1).map((folder) => `${folder}/Slack.app`),
    },
    install: {
      summary:
        'Slack 공식 설치 파일을 받아 서명을 확인한 뒤 내 계정의 응용 프로그램 폴더에 넣어요.',
      automatic: true,
      steps: [
        { kind: 'stop-if-running', image: 'Slack', message: SLACK_RUNNING },
        {
          kind: 'mac-signed-app',
          release: 'slack-mac',
          app: 'Slack.app',
          folder: MAC_APP_FOLDERS[0],
        },
      ],
    },
  },
  // No hash, no lookup of the newest image, and a Developer ID team not yet read: a link only
  // (SPEC 3.12, ADR-031). The app's name is the publisher's install-macos.md; verify on a Mac.
  'ego-lite': {
    description: 'AI가 웹사이트를 열고 다루는 브라우저예요. 공식 페이지에서 직접 설치해 주세요.',
    check: {
      kind: 'file',
      path: `${MAC_APP_FOLDERS[0]}/ego lite.app`,
      orPaths: MAC_APP_FOLDERS.slice(1).map((folder) => `${folder}/ego lite.app`),
    },
    install: {
      summary: '자동으로 설치하지 않아요. 공식 페이지에서 직접 설치해 주세요.',
      automatic: false,
      steps: [
        {
          kind: 'manual',
          message: 'ego lite 공식 페이지의 내려받기 버튼으로 직접 설치해 주세요.',
          url: EGO_DOWNLOADS,
        },
      ],
    },
    mayElevate: false,
  },
  'paseo-settings': {
    check: {
      kind: 'paseo-settings',
      file: '%HOME%/Library/Application Support/Paseo/desktop-settings.json',
    },
    install: {
      summary: 'Paseo가 꺼져 있을 때 그 설정 하나만 켜요. 먼저 백업해요.',
      automatic: true,
      steps: [{ kind: 'paseo-settings' }],
    },
  },
};

/** Every item as Windows has it; `catalogFor` gives another platform's. */
export const catalog: SetupCatalog = { groups, items };

const macItems: SetupItem[] = items.flatMap((item) => {
  const variant = Object.hasOwn(mac, item.id) ? mac[item.id] : undefined;
  if (variant) return [{ ...item, ...variant, platforms: ['win32', 'darwin'] }];
  return item.platforms?.includes('darwin') ? [item] : [];
});

/** The items of one platform, and the groups that hold them; Windows when an item names none. */
export function catalogFor(platform: string): SetupCatalog {
  const own =
    platform === 'darwin'
      ? macItems
      : items.filter((item) => (item.platforms ?? ['win32']).some((p) => p === platform));
  return {
    groups: groups.filter((group) => own.some((item) => item.group === group.id)),
    items: own,
  };
}
