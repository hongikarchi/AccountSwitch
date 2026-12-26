import { posix, win32 } from 'node:path';
import { expandPath, type Env } from './environment.ts';
import { MAC_PASEO_CLI_FOLDERS, PASEO_FOLDERS } from './program-places.ts';

/** How to run Paseo's CLI without a shell, or undefined when Paseo is not installed. */
export function paseoCli(deps: {
  platform: string;
  env: Env;
  home: string;
  exists: (path: string) => boolean;
}) {
  if (deps.platform === 'win32') {
    // `paseo.cmd` only runs Paseo.exe as Node; a .cmd cannot take JSON arguments safely.
    for (const template of PASEO_FOLDERS) {
      const folder = expandPath(template, deps.env, deps.home);
      const program = win32.join(folder, 'Paseo.exe');
      const resources = win32.join(folder, 'resources');
      const runner = win32.join(
        resources,
        'app.asar.unpacked',
        'dist',
        'daemon',
        'node-entrypoint-runner.js',
      );
      if (!deps.exists(program) || !deps.exists(runner)) continue;
      const cli = win32.join(
        resources,
        'app.asar',
        'node_modules',
        '@getpaseo',
        'cli',
        'dist',
        'index.js',
      );
      return (args: string[]) => ({
        program,
        args: ['--disable-warning=DEP0040', runner, 'node-script', cli, ...args],
        env: { ELECTRON_RUN_AS_NODE: '1', PASEO_NODE_ENV: 'production' },
      });
    }
    return undefined;
  }
  if (deps.platform === 'darwin')
    for (const template of MAC_PASEO_CLI_FOLDERS) {
      const folder = expandPath(template, deps.env, deps.home);
      const program = posix.join(folder, 'Paseo.app', 'Contents', 'Resources', 'bin', 'paseo');
      if (deps.exists(program)) return (args: string[]) => ({ program, args, env: {} });
    }
  return undefined;
}

export type PaseoCli = NonNullable<ReturnType<typeof paseoCli>>;
