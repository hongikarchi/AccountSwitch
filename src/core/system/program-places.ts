// Where Git, GitHub CLI, Node and Paseo install, in the order they are looked in (SPEC 3.3, 3.12).
// Templates for `expandPath`. The Windows shell repeats PASEO_FOLDERS (ShellForm.cs); a test compares.

/** Git's install folders. Its programs are in `cmd`. */
export const GIT_ROOTS = ['%ProgramFiles%\\Git', '%LOCALAPPDATA%\\Programs\\Git'];
export const GIT_FOLDERS = GIT_ROOTS.map((folder) => `${folder}\\cmd`);
export const GH_FOLDERS = ['%ProgramFiles%\\GitHub CLI', '%LOCALAPPDATA%\\Programs\\GitHub CLI'];
export const NODE_FOLDERS = ['%ProgramFiles%\\nodejs'];
/**
 * Where Paseo installs: for the current user (what the wizard installs), or for every user. Paseo's
 * CLI runs from the same folders (SPEC 3.11).
 */
export const PASEO_FOLDERS = ['%LOCALAPPDATA%\\Programs\\Paseo', '%ProgramFiles%\\Paseo'];

/** Where user-scope programs live on macOS. */
export const MAC_BIN = '%HOME%/.local/bin';
/** The Node the wizard installs: the unpacked tarball, whole. */
export const MAC_NODE = '%HOME%/.local/node';
export const MAC_NODE_BIN = `${MAC_NODE}/bin`;
/** Looked in after PATH, Homebrew's own last; the engine's PATH ends with these (SPEC 3.12). */
export const MAC_FOLDERS = [MAC_BIN, MAC_NODE_BIN, '/opt/homebrew/bin', '/usr/local/bin'];
/** The user's own applications folder first: it is where the wizard installs. */
export const MAC_APP_FOLDERS = ['%HOME%/Applications', '/Applications'];
/** Paseo's CLI is looked for in the other order (SPEC 3.11). */
export const MAC_PASEO_CLI_FOLDERS = ['/Applications', '%HOME%/Applications'];
