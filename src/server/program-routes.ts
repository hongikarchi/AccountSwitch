import type { executable, status } from '../core/cli.ts';
import { providers } from '../core/providers.ts';
import type { Routes } from './routes.ts';

interface Needs {
  executable: typeof executable;
  /** Asks a CLI about its own login, the one in use. */
  status: typeof status;
  /** SPEC 3.10: Claude Code is missing only because an update stopped midway. */
  claudeUpdateStuck: () => boolean;
}

/** Whether Claude Code and Codex CLI are there and signed in. */
export const programRoutes = ({ executable, status, claudeUpdateStuck }: Needs): Routes => ({
  'GET /api/v1/providers': (_request, url) => {
    // ?installed=1: only whether each CLI is there (cheap enough to ask every few seconds).
    const quick = url.searchParams.get('installed') === '1';
    return Promise.all(
      providers.map(async (p) => {
        const installed = !!executable(p);
        // The 계정 tab offers 고치기.
        const stuck = p === 'claude-cli' && claudeUpdateStuck();
        return {
          id: p,
          installed,
          ...(stuck ? { stuck } : {}),
          ...(quick ? {} : await status(p, executable(p))),
        };
      }),
    );
  },
});
