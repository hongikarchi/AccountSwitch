import { z } from 'zod';
import type { Launcher } from '../core/launcher/launcher.ts';
import type { PaseoLauncher } from '../core/launcher/launcher-paseo.ts';
import { providers } from '../core/providers.ts';
import { body, type Routes } from './routes.ts';

/** "Paseo 열기" and "터미널 열기" (SPEC 4). */
export const launcherRoutes = (launcher: Launcher, paseoLauncher: PaseoLauncher): Routes => ({
  // What can open, and the browser fallback.
  'GET /api/v1/launcher': () => ({ ...launcher.status(), paseo: paseoLauncher.available() }),
  'POST /api/v1/launcher/open': async (request) => {
    const input = z
      .object({ provider: z.enum(providers), folder: z.string().max(4096) })
      .strict()
      .parse(await body(request));
    return launcher.open(input.provider, input.folder);
  },
  // Paseo 열기 (SPEC 4.1): the folder's workspace, and the Paseo window brought to it.
  'POST /api/v1/launcher/paseo': async (request) => {
    const input = z
      .object({ folder: z.string().max(4096) })
      .strict()
      .parse(await body(request));
    return paseoLauncher.open(input.folder);
  },
});
