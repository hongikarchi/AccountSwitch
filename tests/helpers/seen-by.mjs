// What a stand-in for gh, git, wrangler or vercel was started with, besides its arguments: which
// program ran it and which script (one that npm installed), in which folder and with which
// environment. One JSON line per start in `seen.log`.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function seenBy(name, folder) {
  const { FAKE_BY: by = process.execPath, ...env } = process.env;
  delete env.FAKE_DEPLOY_KIND; // fake-wrangler.mjs and fake-vercel.mjs set it.
  delete env.__CF_USER_TEXT_ENCODING; // macOS sets it in a program that runs.
  const script = process.argv[1]?.includes('node_modules') ? process.argv[1] : undefined;
  const seen = { name, by, script, cwd: process.cwd(), env };
  appendFileSync(join(folder, 'seen.log'), JSON.stringify(seen) + '\n');
}
