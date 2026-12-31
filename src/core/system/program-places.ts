import { values } from '../setup-manifest.ts';

// Where Node and Paseo install, in the order they are looked in (SPEC 3.3, 3.12). Templates for
// `expandPath`.

export const NODE_FOLDERS: string[] = [values.node];
/**
 * Where Paseo installs: for the current user (what the wizard installs), or for every user. Paseo's
 * CLI runs from the same folders (SPEC 3.11).
 */
export const PASEO_FOLDERS: string[] = [values.paseo.user, values.paseo.everyone];

/** Looked in after PATH on macOS; the engine's PATH ends with these (SPEC 3.12). */
export const MAC_FOLDERS: string[] = values.macFolders;
/** The user's own applications folder first: it is where the wizard installs. */
export const MAC_APP_FOLDERS: string[] = [values.macApps.user, values.macApps.everyone];
/** Paseo's CLI is looked for in the other order (SPEC 3.11). */
export const MAC_PASEO_CLI_FOLDERS = [...MAC_APP_FOLDERS].reverse();
