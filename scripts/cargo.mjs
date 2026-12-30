// Builds the Rust programs of this repository. rustup puts cargo into the home folder, which is not
// always on the PATH.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const own = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');

/**
 * For what is installed: the C runtime goes into the program, because a fresh Windows PC does not have
 * vcruntime140.dll.
 */
export const WITH_C_RUNTIME = [
  '--config',
  "target.x86_64-pc-windows-msvc.rustflags=['-Ctarget-feature=+crt-static']",
];

/** `cargo build` of the crate in `folder`, as its lock file says; ends the script when it fails. */
export function cargoBuild(folder, target, ...options) {
  const { status, error } = spawnSync(
    existsSync(own) ? own : 'cargo',
    [
      'build',
      '--locked',
      '--manifest-path',
      join(folder, 'Cargo.toml'),
      '--target-dir',
      target,
      ...options,
    ],
    { cwd: root, stdio: 'inherit', windowsHide: true },
  );
  if (error?.code === 'ENOENT')
    console.error('cargo is missing. Rust is needed to build this: https://rustup.rs');
  else if (error) console.error(`cargo: ${error.message}`);
  if (error || status !== 0) process.exit(status || 1);
}
