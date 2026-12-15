import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
export function buildControl() {
  const source = join(root, 'src', 'control');
  const out = join(root, '.build', 'control');
  mkdirSync(out, { recursive: true });
  const userCargo = join(process.env.USERPROFILE ?? '', '.cargo', 'bin', 'cargo.exe');
  const cargo = existsSync(userCargo) ? userCargo : 'cargo';
  const options = { stdio: 'inherit', windowsHide: true, cwd: source };
  execFileSync(
    cargo,
    [
      'build',
      '--locked',
      '--release',
      '--manifest-path',
      'sender/Cargo.toml',
      '--target-dir',
      join(out, 'cargo'),
    ],
    options,
  );
  execFileSync(
    'dotnet',
    ['build', 'rhino/control.csproj', '-c', 'Release', '-o', join(out, 'rhino')],
    options,
  );
  const files = {
    'control.exe': join(out, 'cargo', 'release', 'control.exe'),
    'Control.rhp': join(out, 'rhino', 'Control.rhp'),
    'control.py': join(source, 'blender', 'src', 'control.py'),
    'plugin.cs': join(source, 'zwcad', 'plugin.cs'),
    'pipe.cs': join(source, 'shared', 'pipe.cs'),
  };
  return Object.fromEntries(
    Object.entries(files).map(([name, path]) => {
      const file = join(out, name);
      copyFileSync(path, file);
      return ['control/' + name, file];
    }),
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildControl();
