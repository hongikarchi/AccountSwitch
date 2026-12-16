import type {
  BlenderPlace,
  InstallStep,
  LatestSource,
  MacVariant,
  SetupCatalog,
  SetupGroup,
  SetupItem,
  UpdateSpec,
} from './types.ts';

// The setup catalog (SPEC 3.3): the one place for pinned versions, and pure data the page renders
// from. Change this file and SPEC together (CLAUDE.md, ADR-002).

/**
 * Pinned versions: only where a newer release is known to break something (SPEC 3.3, latest by
 * default). Everything not named here installs latest.
 */
export const PINS = {
  control: { rhino: '1.0.1', zwcad: '1.0.0', blender: '1.0.0' },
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
  /** Only for a PC without Blender; one that is there stays (SPEC 3.3). */
  blender: '5.3.1',
  /** blender-5.3.1-windows-x64.msi, from .../release/Blender5.3/blender-5.3.1.sha256 */
  blenderInstallerSha256: '7fee8f729b655c758097c70800d0e9c582f7308b6c619647d1cf0bfbe423e8b0',
  blenderSeries: '5.3',
} as const;

const PROGRAM_FILES = '%ProgramFiles%';
const LOCAL_BIN = '%USERPROFILE%\\.local\\bin';
const PY_FOLDERS = [
  '%SystemRoot%',
  '%LOCALAPPDATA%\\Programs\\Python\\Launcher',
  '%LOCALAPPDATA%\\Programs\\Python\\Python313',
];
const GIT_ROOTS = [`${PROGRAM_FILES}\\Git`, '%LOCALAPPDATA%\\Programs\\Git'];
const GIT_FOLDERS = GIT_ROOTS.map((folder) => `${folder}\\cmd`);
const GH_FOLDERS = [`${PROGRAM_FILES}\\GitHub CLI`, '%LOCALAPPDATA%\\Programs\\GitHub CLI'];
/**
 * Where Paseo installs: for the current user (what the wizard installs), or for every user. Paseo's
 * CLI runs from the same folders (SPEC 3.11).
 */
export const PASEO_FOLDERS = ['%LOCALAPPDATA%\\Programs\\Paseo', `${PROGRAM_FILES}\\Paseo`];
const PASEO_EXE = PASEO_FOLDERS.map((folder) => `${folder}\\Paseo.exe`);
/** Paseo on Windows keeps the PATH it started with (SPEC 3.3). */
const PASEO_RESTART_MESSAGE =
  'Paseo가 켜져 있습니다. Paseo를 완전히 껐다 켜야 새로 설치한 프로그램을 찾습니다.';
const PASEO_RESTART = { image: 'Paseo.exe', message: PASEO_RESTART_MESSAGE };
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
  'Slack이 켜져 있어서 설치하지 않았습니다. Slack을 완전히 끈 뒤 다시 시도하세요.';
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
/** macOS: nothing opens ego after the install, so the user does (SPEC 3.12). */
const EGO_FIRST_RUN = 'ego lite를 한 번 열어 첫 설정을 끝까지 진행하세요.';
const EGO_RUNNING =
  'ego lite가 켜져 있어서 설치하지 않았습니다. ego lite를 완전히 끈 뒤 다시 시도하세요.';
export const APP_REPOS = {
  'design-system': 'hongikarchi/design-system',
  knowthings: 'hongikarchi/knowthings',
};
const DESIGN_SYSTEM = {
  id: 'design-system',
  label: 'Design System',
  description: '웹 화면의 색과 글자 크기를 조정하고 버튼 같은 부품을 관리합니다.',
} as const;
const KNOWTHINGS = {
  id: 'knowthings',
  label: '알것',
  description:
    '사내 문서를 찾아 출처와 함께 답합니다. 사내 파일 서버가 필요하며 처음 열 때 이름을 입력합니다.',
} as const;
const DESIGN_RUNNING =
  'Design System이 켜져 있어서 설치하지 않았습니다. 완전히 끈 뒤 다시 시도하세요.';
// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
export const RHINOMCP_LAUNCHER = '%LOCALAPPDATA%\\AccountSwitch\\mcp\\rhinomcp-launch.py';
export const RHINO_SETTINGS =
  '%APPDATA%\\McNeel\\Rhinoceros\\8.0\\settings\\settings-Scheme__Default.xml';
export const BLENDER_PLACE: BlenderPlace = {
  root: `${PROGRAM_FILES}\\Blender Foundation`,
  folderPattern: '^Blender (\\d+\\.\\d+)$',
  program: 'blender.exe',
  fallbackSeries: PINS.blenderSeries,
};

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

/** Velopack uses the package name for both the per-user folder and the release asset. */
function velopackItem(
  app: typeof DESIGN_SYSTEM | typeof KNOWTHINGS,
  packageName: string,
  image: string,
  message: string,
  dependsOn: string[],
): SetupItem {
  const root = `%LOCALAPPDATA%\\${packageName}`;
  const installer = {
    kind: 'download-latest',
    source: { repo: APP_REPOS[app.id], asset: `${packageName}-win-Setup.exe` },
    program: FILE,
    args: ['--silent'],
    declinedExitCodes: [],
  } satisfies InstallStep;
  return {
    ...app,
    group: app.id,
    dependsOn,
    check: { kind: 'file', path: `${root}\\current\\${image}`, version: 'velopack' },
    install: {
      summary: '공식 설치 파일을 받아 내 계정에만 설치합니다.',
      automatic: true,
      steps: [{ kind: 'stop-if-running', image, message }, installer],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    update: {
      newest: { installer: installer.source },
      folders: [root],
      inUse: { paths: [under(root)], names: [image] },
      steps: [installer],
    },
  };
}

const GIT_INSTALLER: InstallStep = {
  kind: 'download-latest',
  source: 'git-for-windows',
  program: FILE,
  args: ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
  declinedExitCodes: INNO_DECLINED,
};
/**
 * The MSI over the version that is there. By default Windows Installer closes programs that hold its
 * files and says nothing; with 2 it leaves them running (measured, ADR-034).
 */
function updateMsi(source: LatestSource, sameMajor = false): InstallStep {
  return {
    kind: 'download-latest',
    source,
    ...(sameMajor ? { sameMajor } : {}),
    program: 'msiexec',
    args: ['/i', FILE, '/passive', '/norestart', 'MSIRMSHUTDOWN=2'],
    declinedExitCodes: MSI_DECLINED,
  };
}
/** What is in a folder, and not in another whose name starts the same. */
const under = (folder: string) => `${folder}\\`;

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
      summary: 'pip으로 없는 패키지만 설치합니다.',
      automatic: true,
      steps: [{ kind: 'pip', launcher: 'py', python: PINS.python, packages }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
  };
}

const plugins = [
  {
    id: 'figma',
    label: 'Figma 연결',
    description: 'Claude Code에서 Figma 파일을 읽고 수정합니다.',
    plugin: 'figma@claude-plugins-official',
    repo: 'anthropics/claude-plugins-official',
    note: 'Claude Code 새 대화에서 /mcp를 입력하고 Figma를 선택해 한 번 로그인하세요.',
  },
  {
    id: 'kordoc',
    label: '한글 문서(hwp)',
    description: 'Claude Code에서 한글 문서(hwp, hwpx)를 읽고 만듭니다.',
    plugin: 'kordoc@kordoc',
    repo: 'chrisryugj/kordoc',
  },
] as const;

const groups: SetupGroup[] = [
  {
    id: 'base',
    label: '기본',
    description: 'Claude Code와 Codex CLI로 작업하는 데 필요한 기본 프로그램입니다.',
    optional: false,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    description: '터미널에서 Claude와 함께 작업하는 프로그램입니다.',
    optional: true,
    cli: true,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    description: '터미널에서 ChatGPT 계정으로 작업하는 프로그램입니다.',
    optional: true,
    cli: true,
  },
  ...plugins.map(({ id, label, description }) => ({ id, label, description, optional: true })),
  {
    id: 'paseo',
    label: 'Paseo',
    description: 'Claude Code와 Codex CLI를 한 화면에서 여러 개 띄워 쓰는 프로그램입니다.',
    optional: true,
    defaultPicked: true,
  },
  {
    id: 'ego',
    label: 'ego lite',
    description:
      'AI가 웹사이트를 열고 다루는 브라우저입니다. Windows에서는 설치할 때 관리자 확인 창이 뜹니다.',
    optional: true,
    defaultPicked: true,
  },
  { ...DESIGN_SYSTEM, optional: true },
  { ...KNOWTHINGS, optional: true },
  {
    id: 'rhino',
    label: 'Rhino',
    description:
      'Claude Code나 Codex CLI가 Rhino와 Grasshopper를 다루는 데 필요한 것을 설치합니다. 빠른 연결은 별도로 선택할 수 있습니다.',
    optional: true,
  },
  {
    id: 'blender',
    label: 'Blender',
    description:
      'Claude Code나 Codex CLI가 Blender를 다루는 데 필요한 것을 설치합니다. 빠른 연결은 별도로 선택할 수 있습니다.',
    optional: true,
  },
  {
    id: 'slack',
    label: 'Slack',
    description: '사람이 슬랙 대화를 보고 쓰는 프로그램을 설치합니다.',
    optional: true,
  },
  {
    id: 'zwcad',
    label: 'ZWCAD',
    description: 'ZWCAD 설치 여부를 확인합니다. 빠른 연결은 별도로 선택할 수 있습니다.',
    optional: true,
  },
  {
    id: 'ai',
    label: 'AI 작업 설정',
    description: 'Claude Code·Codex CLI·Paseo로 일하는 규칙과 스킬을 넣습니다.',
    optional: true,
  },
];

/** Where `npm i -g` puts programs on Windows, for the Node the wizard installs (SPEC 3.3). */
const NPM_BIN = '%APPDATA%\\npm';

/** `folder`: what of npm's global packages must not run meanwhile (SPEC 3.13). */
const npmUpdate = (name: string, folder: string, names: string[]): UpdateSpec => ({
  newest: { npm: name },
  folders: [NPM_BIN],
  inUse: { paths: [`${NPM_BIN}\\node_modules\\${folder.replaceAll('/', '\\')}\\`], names },
  steps: [{ kind: 'npm-global', package: `${name}@latest` }],
});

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
      summary: 'npm으로 설치합니다. Node.js가 먼저 필요합니다.',
      automatic: true,
      pathFolders: onPath(name, [NPM_BIN]),
      steps: [{ kind: 'npm-global', package: name }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    update: npmUpdate(name, name, []),
  };
}

function controlItem(host: 'rhino' | 'zwcad' | 'blender', name: string): SetupItem {
  return {
    id: host + '-control',
    group: host,
    label: name + ' 빠른 연결',
    description: '같은 Windows 계정에서 보내는 코드를 실행합니다. 설치 후 프로그램을 다시 여세요.',
    dependsOn: [host],
    check: { kind: 'window-control', host },
    install: {
      summary: '현재 사용자에게만 설치합니다.',
      automatic: true,
      steps: [{ kind: 'window-control' }],
    },
    pinnedVersion: PINS.control[host],
    mayElevate: false,
  };
}

const items: SetupItem[] = [
  {
    id: 'git',
    label: 'Git',
    description: '파일의 변경 기록을 관리하는 프로그램입니다.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'git', args: ['--version'], versionPattern: 'git version (\\S+)' }],
      knownFolders: GIT_FOLDERS,
      orFilesExist: GIT_FOLDERS.map((folder) => `${folder}\\git.exe`),
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받습니다.',
      automatic: true,
      pathFolders: onPath('git', GIT_FOLDERS),
      steps: [winget('Git.Git'), GIT_INSTALLER],
    },
    pinnedVersion: 'latest',
    // An account in Administrators gets the prompt; a standard account installs per user without.
    mayElevate: true,
    update: {
      newest: { installer: 'git-for-windows' },
      folders: GIT_ROOTS,
      // Its bash and tools too: Claude Code runs them.
      inUse: { paths: GIT_ROOTS.map(under), names: ['git.exe', 'bash.exe', 'sh.exe'] },
      steps: [GIT_INSTALLER],
    },
  },
  {
    id: 'gh',
    label: 'GitHub CLI',
    description: '작업을 GitHub에 올리고 받는 프로그램입니다. 처음 한 번은 로그인해야 합니다.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'gh', args: ['--version'], versionPattern: 'gh version (\\S+)' }],
      knownFolders: GH_FOLDERS,
      orFilesExist: GH_FOLDERS.map((folder) => `${folder}\\gh.exe`),
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받습니다.',
      automatic: true,
      pathFolders: onPath('gh', GH_FOLDERS),
      steps: [winget('GitHub.cli'), latestMsi('gh')],
    },
    pinnedVersion: 'latest',
    // The MSI installs for all users.
    mayElevate: true,
    update: {
      newest: { installer: 'gh' },
      folders: GH_FOLDERS,
      inUse: { paths: GH_FOLDERS.map(under), names: ['gh.exe'] },
      steps: [updateMsi('gh')],
    },
  },
  {
    id: 'node',
    label: 'Node.js',
    description: 'Codex CLI와 배포 프로그램을 돌리는 데 필요한 실행 환경입니다.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'command',
      commands: [{ program: 'node', args: ['-v'], versionPattern: 'v?(\\d+\\.\\d+\\.\\d+)' }],
      knownFolders: [`${PROGRAM_FILES}\\nodejs`],
      acceptVersion: `>=${PINS.nodeMinimumMajor}`,
    },
    install: {
      summary: 'winget으로 최신 LTS를 설치하고, 안 되면 공식 설치 파일을 받습니다.',
      automatic: true,
      pathFolders: onPath('node', [`${PROGRAM_FILES}\\nodejs`]),
      // Without `--version` this id installs the newest LTS (SPEC 3.3).
      steps: [winget('OpenJS.NodeJS.LTS'), latestMsi('node-lts')],
    },
    pinnedVersion: 'latest',
    mayElevate: true,
    update: {
      newest: { installer: 'node-lts', sameMajor: true },
      folders: [`${PROGRAM_FILES}\\nodejs`],
      unlessVariable: 'NVM_SYMLINK',
      inUse: { paths: [under(`${PROGRAM_FILES}\\nodejs`)], names: ['node.exe'] },
      steps: [updateMsi('node-lts', true)],
    },
  },
  // The deploy CLIs (SPEC 3.3, #169, #170): installed only; the 키 tab's 연결 rows sign them in.
  npmCliItem(
    'wrangler',
    'Cloudflare 배포 프로그램 (wrangler)',
    '웹페이지와 간단한 서버를 Cloudflare에 올리는 프로그램입니다. 처음 한 번은 키 탭에서 연결해야 합니다.',
  ),
  npmCliItem(
    'vercel',
    'Vercel 배포 프로그램 (vercel)',
    '웹 앱을 Vercel에 올리는 프로그램입니다. 처음 한 번은 키 탭에서 연결해야 합니다.',
  ),
  {
    id: 'uv',
    label: 'uv',
    description: 'Python 도구를 설치하고 실행하는 프로그램입니다.',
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
      summary: '공식 설치 스크립트로 내 계정에만 설치합니다.',
      automatic: true,
      pathFolders: [...onPath('uv', [LOCAL_BIN]), ...onPath('uvx', [LOCAL_BIN])],
      steps: [{ kind: 'powershell-script', url: 'https://astral.sh/uv/install.ps1' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    update: {
      newest: { github: 'astral-sh/uv' },
      folders: [LOCAL_BIN],
      // A running uv.exe is no obstacle to `uv self update`; these are (measured, ADR-034).
      inUse: {
        paths: [`${LOCAL_BIN}\\uvx.exe`, `${LOCAL_BIN}\\uvw.exe`],
        names: ['uvx.exe', 'uvw.exe'],
      },
      steps: [{ kind: 'uv-self-update', folders: [LOCAL_BIN] }],
    },
  },
  {
    id: 'python',
    label: `Python ${PINS.python}`,
    description: '모델링과 문서 작업 스크립트를 돌리는 언어입니다.',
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
      summary: 'winget으로 내 계정에만 설치하고, 안 되면 공식 설치 파일을 받습니다.',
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
    description: '스크립트 실행 허용, 프로그램 경로, 한글 깨짐 방지 설정을 맞춥니다.',
    group: 'base',
    dependsOn: [],
    check: {
      kind: 'environment',
      userPathFolder: LOCAL_BIN,
      userVariables: { PYTHONUTF8: '1' },
      allowedPolicies: ['RemoteSigned', 'Unrestricted', 'Bypass'],
    },
    install: {
      summary: '빠진 설정만 내 계정에 추가합니다.',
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
    '엑셀·PDF·이미지, 지도(SHP·좌표계), Rhino 파일을 코드로 다루는 패키지입니다.',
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
    // SPEC 3.3, ADR-033: nothing to install. Its row shows only while an earlier version's
    // connections for every project are still there, and goes with them.
    id: 'shared-mcp',
    label: '모든 프로젝트에 켜진 Rhino·Blender 연결',
    description: '예전 버전이 넣은 연결입니다. 대화마다 켜져서 메모리를 씁니다.',
    group: 'base',
    dependsOn: [],
    check: { kind: 'shared-mcp' },
    install: {
      summary: '백업한 뒤 지웁니다. 직접 넣거나 고친 연결은 그대로 둡니다.',
      automatic: true,
      steps: [{ kind: 'remove-shared-mcp' }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  // Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
  {
    id: 'retired-mcp',
    label: '이전 모델링 연결',
    description: '빠른 연결로 바뀌기 전에 쓰던 플러그인과 실행 파일을 정리합니다.',
    group: 'base',
    dependsOn: [],
    check: { kind: 'retired-mcp' },
    install: {
      summary: 'Rhino와 Blender를 닫은 뒤 백업하고 지웁니다.',
      automatic: true,
      steps: [{ kind: 'remove-retired-mcp' }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    description: '터미널에서 Claude와 함께 작업하는 프로그램입니다.',
    group: 'claude',
    dependsOn: [],
    check: { kind: 'cli', provider: 'claude-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: '공식 설치 스크립트로 설치합니다.',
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
    description: '터미널에서 ChatGPT 계정으로 작업하는 프로그램입니다.',
    group: 'codex',
    dependsOn: ['node'],
    check: { kind: 'cli', provider: 'codex-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: 'npm으로 설치합니다. Node.js가 먼저 필요합니다.',
      automatic: true,
      pathFolders: onPath('codex', ['%APPDATA%\\npm']),
      noteIfRunning: PASEO_RESTART,
      steps: [{ kind: 'npm-global', package: '@openai/codex' }],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    update: npmUpdate('@openai/codex', '@openai', ['codex.exe']),
  },
  ...plugins.map(
    ({ id, label, description, ...source }): SetupItem => ({
      id,
      label,
      description,
      group: id,
      dependsOn: ['claude'],
      check: { kind: 'claude-plugin', plugin: source.plugin },
      install: {
        summary: 'Claude Code에 내 계정용으로 설치합니다.',
        automatic: true,
        steps: [{ kind: 'claude-plugin', ...source }],
      },
      pinnedVersion: 'latest',
      mayElevate: false,
      platforms: ['win32', 'darwin'],
    }),
  ),
  {
    id: 'paseo',
    label: 'Paseo',
    description: 'Claude Code와 Codex CLI 대화를 한 화면에서 여러 개 열어 두고 쓰게 합니다.',
    group: 'paseo',
    dependsOn: [],
    check: { kind: 'file', path: PASEO_EXE[0], orPaths: PASEO_EXE.slice(1) },
    install: {
      summary: 'winget으로 내 계정에만 설치하고, 안 되면 공식 설치 파일을 받습니다.',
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
    description: 'Paseo 창을 닫아도 에이전트가 멈추지 않고 하던 일을 계속합니다.',
    group: 'paseo',
    dependsOn: ['paseo'],
    check: { kind: 'paseo-settings', file: '%APPDATA%\\Paseo\\desktop-settings.json' },
    install: {
      summary: 'Paseo가 꺼져 있을 때 그 설정 하나만 켭니다. 먼저 백업합니다.',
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
      'AI가 웹사이트를 열고 다루는 브라우저입니다. 설치한 뒤 ego가 여는 첫 설정 창을 끝까지 진행하세요.',
    group: 'ego',
    dependsOn: [],
    check: { kind: 'file', path: EGO_APP_PLACES[0], orPaths: EGO_APP_PLACES.slice(1) },
    install: {
      summary: 'winget으로 설치합니다. 관리자 확인 창이 뜹니다.',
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
            'winget으로 설치하지 못했습니다. ego lite 공식 페이지의 내려받기 버튼으로 직접 설치하세요.',
          url: EGO_DOWNLOADS,
        },
      ],
    },
    pinnedVersion: 'latest',
    // Its installer installs for every user under Program Files and asks for elevation (measured).
    mayElevate: true,
    platforms: ['win32', 'darwin'],
  },
  velopackItem(DESIGN_SYSTEM, 'DesignSystem.App', 'DesignSystem.exe', DESIGN_RUNNING, ['git']),
  velopackItem(
    KNOWTHINGS,
    'KnowThings.Reader',
    'KnowThings.exe',
    '작업 표시줄 알림 영역에서 알것을 종료한 뒤 다시 시도하세요.',
    [],
  ),
  {
    id: 'rhino',
    label: `Rhino ${PINS.rhino}`,
    description: '3D 모델링 프로그램입니다. 직접 설치하세요.',
    group: 'rhino',
    dependsOn: [],
    check: { kind: 'file', path: `${PROGRAM_FILES}\\Rhino 8\\System\\Rhino.exe` },
    install: {
      summary: '자동으로 설치할 수 없습니다. 직접 설치하세요.',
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
    id: 'rhino-settings',
    label: 'Rhino 설정',
    description: '읽기 전용으로 열리는 파일을 알리도록 설정합니다.',
    group: 'rhino',
    dependsOn: ['rhino'],
    check: {
      kind: 'rhino-settings',
      settingsFile: RHINO_SETTINGS,
    },
    install: {
      summary: 'Rhino가 꺼져 있을 때 설정 파일을 바꿉니다. 먼저 백업합니다.',
      automatic: true,
      steps: [{ kind: 'rhino-settings' }],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  {
    id: 'blender',
    label: 'Blender',
    description: '3D 모델링과 렌더링 프로그램입니다. 이미 있으면 그대로 둡니다.',
    group: 'blender',
    dependsOn: [],
    check: {
      kind: 'blender',
      place: BLENDER_PLACE,
      minimumVersion: '3.0',
      versionPattern: '^Blender (\\d+\\.\\d+\\.\\d+)',
      uninstallNamePattern: '^Blender(\\s+\\d+(\\.\\d+)*(\\s+LTS)?)?$',
    },
    install: {
      summary: 'winget으로 설치하고, 안 되면 공식 설치 파일을 받습니다.',
      automatic: true,
      // The package declares UpgradeBehavior: uninstallPrevious (SPEC 3.3).
      warnIfOtherVersion: '설치하면 지금 있는 다른 버전의 Blender가 지워질 수 있습니다.',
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
    // SPEC 3.3, ADR-020: the program a person reads Slack in. Claude Code does not need it.
    id: 'slack-app',
    label: 'Slack 프로그램',
    description: '사람이 슬랙 대화를 보고 쓰는 프로그램입니다. 이미 있으면 그대로 둡니다.',
    group: 'slack',
    dependsOn: [],
    check: { kind: 'file', path: SLACK_APP_PLACES[0], orPaths: SLACK_APP_PLACES.slice(1) },
    install: {
      summary: 'winget으로 내 계정에만 설치합니다.',
      automatic: true,
      steps: [
        { kind: 'stop-if-running', image: 'slack.exe', message: SLACK_RUNNING },
        winget('SlackTechnologies.Slack', '--scope', 'user'),
        // Slack states no hash for its installer, so none of ours runs behind winget (ADR-020).
        {
          kind: 'manual',
          message:
            'winget으로 설치하지 못했습니다. Slack 공식 내려받기 페이지에서 직접 설치하세요.',
          url: 'https://slack.com/downloads/windows',
        },
      ],
    },
    pinnedVersion: 'latest',
    mayElevate: false,
    platforms: ['win32', 'darwin'],
  },
  {
    // SPEC 3.3, ADR-004: nothing to install beside uv; the connection is each project's (ADR-033).
    id: 'zwcad',
    label: 'ZWCAD',
    description: 'CAD 프로그램입니다. 이미 있으면 그대로 둡니다.',
    group: 'zwcad',
    dependsOn: [],
    check: { kind: 'zwcad', program: 'ZWCAD.exe' },
    install: {
      summary: '자동으로 설치할 수 없습니다. 직접 설치하세요.',
      automatic: false,
      steps: [
        {
          kind: 'manual',
          message: 'ZWCAD를 먼저 설치하세요',
          url: 'https://www.zwsoft.com/kr/product/zwcad',
        },
      ],
    },
    pinnedVersion: null,
    mayElevate: false,
  },
  controlItem('rhino', 'Rhino · Grasshopper'),
  controlItem('blender', 'Blender'),
  controlItem('zwcad', 'ZWCAD'),
  {
    // SPEC 3.11: the content of setup-content/. One press, one way (ADR-024).
    id: 'ai-settings',
    label: 'AI 작업 설정',
    description: '전체 규칙, Claude 설정, 스킬, Paseo 설정을 넣습니다.',
    group: 'ai',
    dependsOn: [],
    check: { kind: 'ai-settings' },
    install: {
      summary:
        '규칙과 스킬을 최신으로 맞추고, 설정은 없는 것만 채웁니다. 바꾸는 파일은 먼저 백업합니다.',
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
const MAC_BIN = '%HOME%/.local/bin';
/** The Node the wizard installs: the unpacked tarball, whole. */
const MAC_NODE = '%HOME%/.local/node';
const MAC_NODE_BIN = `${MAC_NODE}/bin`;
/** Looked in after PATH; the engine's PATH already ends with these (SPEC 3.12). */
export const MAC_FOLDERS = [MAC_BIN, MAC_NODE_BIN, '/opt/homebrew/bin', '/usr/local/bin'];
const MAC_PYTHON = `python${PINS.python}`;
/** The user's own applications folder first: it is where the wizard installs. */
const MAC_APP_FOLDERS = ['%HOME%/Applications', '/Applications'];
const DESIGN_MAC = {
  kind: 'mac-app',
  source: { repo: APP_REPOS['design-system'], asset: 'DesignSystem.dmg' },
  app: 'Design System.app',
  folder: MAC_APP_FOLDERS[0],
} satisfies InstallStep;
const MAC_PASEO_RESTART = { image: 'Paseo', message: PASEO_RESTART_MESSAGE };

/** What the check looks for is what the install installs, as `pipItem` on Windows. */
function macPackages(id: string): MacVariant {
  const windows = items.find((item) => item.id === id) as SetupItem;
  const packages = windows.check.kind === 'pip' ? windows.check.packages : [];
  return {
    dependsOn: ['python', 'uv'],
    check: { kind: 'python-packages', program: MAC_PYTHON, knownFolders: MAC_FOLDERS, packages },
    install: {
      summary: 'uv로 없는 패키지만 설치합니다.',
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
      summary: 'npm으로 내 계정에만 설치합니다. Node.js가 먼저 필요합니다.',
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
      summary: "Apple의 개발자 도구에 들어 있습니다. 화면에 뜨는 창에서 '설치'를 누르세요.",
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
      summary: '공식 파일을 받아 내 계정에만 설치합니다.',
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
      summary: '공식 최신 LTS를 받아 내 계정에만 설치합니다.',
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
      summary: '공식 설치 스크립트로 내 계정에만 설치합니다.',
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
      summary: 'uv로 내 계정에만 설치합니다. 원래 있던 python3는 그대로 둡니다.',
      automatic: true,
      pathFolders: onPath(MAC_PYTHON, [MAC_BIN]),
      steps: [{ kind: 'uv-python', version: PINS.python, folders: MAC_FOLDERS }],
    },
  },
  env: {
    description: '새로 여는 터미널이 설치한 프로그램을 찾도록 경로를 맞춥니다.',
    check: { kind: 'shell-path', folders: [MAC_BIN] },
    install: {
      summary: '터미널 설정 파일에 빠진 경로만 추가합니다. 먼저 백업합니다.',
      automatic: true,
      steps: [{ kind: 'shell-path', folders: [MAC_BIN] }],
    },
  },
  'py-packages': macPackages('py-packages'),
  claude: {
    check: { kind: 'cli', provider: 'claude-cli', versionPattern: '(\\d+\\.\\d+\\.\\S+)' },
    install: {
      summary: '공식 설치 스크립트로 설치합니다.',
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
      summary: 'npm으로 내 계정에만 설치합니다. Node.js가 먼저 필요합니다.',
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
      summary: '공식 설치 파일을 받아 내 계정의 응용 프로그램 폴더에 넣습니다.',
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
        'Slack 공식 설치 파일을 받아 서명을 확인한 뒤 내 계정의 응용 프로그램 폴더에 넣습니다.',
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
  // No hash from its publisher, so its signature is checked, as Slack's is (SPEC 3.12, ADR-031).
  'ego-lite': {
    description: `AI가 웹사이트를 열고 다루는 브라우저입니다. 설치한 뒤 ${EGO_FIRST_RUN}`,
    check: {
      kind: 'file',
      path: `${MAC_APP_FOLDERS[0]}/ego lite.app`,
      orPaths: MAC_APP_FOLDERS.slice(1).map((folder) => `${folder}/ego lite.app`),
    },
    install: {
      summary: '공식 설치 파일을 받아 서명을 확인한 뒤 내 계정의 응용 프로그램 폴더에 넣습니다.',
      automatic: true,
      steps: [
        { kind: 'stop-if-running', image: 'ego lite', message: EGO_RUNNING },
        {
          kind: 'mac-signed-app',
          release: 'ego-mac',
          app: 'ego lite.app',
          folder: MAC_APP_FOLDERS[0],
          bundleId: 'com.citrolabs.ego.lite',
          note: `이제 ${EGO_FIRST_RUN}`,
        },
      ],
    },
    mayElevate: false,
  },
  [DESIGN_SYSTEM.id]: {
    check: {
      kind: 'file',
      path: `${MAC_APP_FOLDERS[0]}/${DESIGN_MAC.app}`,
      orPaths: MAC_APP_FOLDERS.slice(1).map((folder) => `${folder}/${DESIGN_MAC.app}`),
      version: { bundleId: 'com.hongikarchi.design-system' },
    },
    install: {
      summary: '공식 설치 파일을 받아 내 계정의 응용 프로그램 폴더에 넣습니다.',
      automatic: true,
      steps: [
        { kind: 'stop-if-running', image: 'DesignSystem', message: DESIGN_RUNNING },
        DESIGN_MAC,
      ],
    },
    update: {
      newest: { installer: DESIGN_MAC.source },
      folders: MAC_APP_FOLDERS,
      inUse: { paths: [], names: ['DesignSystem'] },
      steps: [DESIGN_MAC],
    },
  },
  'paseo-settings': {
    check: {
      kind: 'paseo-settings',
      file: '%HOME%/Library/Application Support/Paseo/desktop-settings.json',
    },
    install: {
      summary: 'Paseo가 꺼져 있을 때 그 설정 하나만 켭니다. 먼저 백업합니다.',
      automatic: true,
      steps: [{ kind: 'paseo-settings' }],
    },
  },
};

/** Every item as Windows has it; `catalogFor` gives another platform's. */
export const catalog: SetupCatalog = { groups, items };

const macItems: SetupItem[] = items.flatMap((item) => {
  const variant = Object.hasOwn(mac, item.id) ? mac[item.id] : undefined;
  // Only a Mac variant's own update steps apply here (SPEC 3.13).
  const { update: _update, ...shared } = item;
  if (variant) return [{ ...shared, ...variant, platforms: ['win32', 'darwin'] }];
  return item.platforms?.includes('darwin') ? [shared] : [];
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
