import fs, { existsSync, realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

/**
 * As while another program holds `file` open on Windows: it can be read but not replaced (EPERM),
 * until the test ends or the result is called.
 */
export function hold(t, file) {
  const { renameSync } = fs;
  const held = realpathSync(file);
  fs.renameSync = (from, to) => {
    if (existsSync(to) && realpathSync(to) === held)
      throw Object.assign(new Error('EPERM: ' + to), { code: 'EPERM' });
    renameSync(from, to);
  };
  syncBuiltinESMExports();
  const release = () => {
    fs.renameSync = renameSync;
    syncBuiltinESMExports();
  };
  t.after(release);
  return release;
}
