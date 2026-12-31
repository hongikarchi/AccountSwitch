import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * AccountSwitch's data folder: `ACCOUNTSWITCH_DATA`, or the platform's per-user app folder. Only
 * the path; the engine creates it at start.
 */
export function dataFolder(env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  return (
    env.ACCOUNTSWITCH_DATA ||
    (platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'AccountSwitch')
      : join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AccountSwitch'))
  );
}
