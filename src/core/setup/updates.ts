import { win32 } from 'node:path';
import type { CheckDeps } from './checks.ts';
import { expandPath, getEnv, locateProgram } from '../system/environment.ts';
import { findLatest, type ReadText } from './install-latest.ts';
import type { CheckReport, SetupItem, UpdateNews, UpdateSpec } from './types.ts';

// SPEC 3.13: which installed programs have a newer version. Reads version numbers only; nothing is
// installed here.

/** Kept this long, and this long at least even when the user asks again. */
const KEEP_MS = 6 * 60 * 60 * 1000;
const AGAIN_MS = 10 * 60 * 1000;

/**
 * `2.56.1.windows.2` (what git says) and `2.56.1.2` (what its installer is named) are the same, and
 * `.windows.1` is the plain version. Undefined: not a plain version, such as a preview.
 */
export function plainVersion(text: string | undefined) {
  const [, version, build] =
    /^v?(\d+\.\d+\.\d+(?:\.\d+)?)(?:\.windows\.(\d+))?$/.exec(text?.trim() ?? '') ?? [];
  if (!version) return undefined;
  return build && build !== '1' ? `${version}.${build}` : version;
}

/** Whether `latest` is certainly newer than `installed`; false when either cannot be read. */
export function isNewer(latest: string | undefined, installed: string | undefined) {
  const [a, b] = [plainVersion(latest), plainVersion(installed)].map((version) =>
    version?.split('.').map(Number),
  );
  if (!a || !b) return false;
  for (let i = 0; i < 4; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/** The major version an update stays in, when its item says so. */
export const majorFor = (spec: UpdateSpec, installed: string | undefined) =>
  'installer' in spec.newest && spec.newest.sameMajor
    ? plainVersion(installed)?.split('.')[0]
    : undefined;

/** The number of the newest version, from its publisher. Throws when the answer has another shape. */
export async function newestVersion(spec: UpdateSpec, installed: string, read: ReadText) {
  const { newest } = spec;
  if ('installer' in newest)
    return (await findLatest(newest.installer, read, majorFor(spec, installed))).version;
  const [url, key] =
    'npm' in newest
      ? [`https://registry.npmjs.org/${newest.npm}/latest`, 'version']
      : [`https://api.github.com/repos/${newest.github}/releases/latest`, 'tag_name'];
  const answer = JSON.parse((await read(url)).toString('utf8')) as Record<string, unknown> | null;
  const version = plainVersion(String(answer?.[key]));
  if (!version) throw new Error('LATEST_UNKNOWN');
  return version;
}

/** Whether the program that runs is the one an install of ours put there. */
export function isOurs(
  item: SetupItem,
  deps: Pick<CheckDeps, 'env' | 'home' | 'exists' | 'platform' | 'executable'>,
) {
  const { update, check } = item;
  if (!update || (update.unlessVariable && getEnv(deps.env, update.unlessVariable))) return false;
  const path = (template: string) => expandPath(template, deps.env, deps.home);
  // File checks only look at the exact app locations named by the manifest.
  if (check.kind === 'file')
    return [check.path, ...(check.orPaths ?? [])].some((file) => deps.exists(path(file)));
  const file =
    check.kind === 'cli'
      ? deps.executable(check.provider)
      : check.kind === 'command'
        ? locateProgram(
            check.commands[0].program,
            check.knownFolders.map(path),
            deps.env,
            deps.exists,
            deps.platform,
          )?.file
        : undefined;
  return !!file && update.folders.some((folder) => isInside(file, path(folder)));
}

/** Windows paths, in any letter case. */
export function isInside(file: string, folder: string) {
  const rest = win32.relative(folder.toLowerCase(), file.toLowerCase());
  return rest !== '' && !rest.startsWith('..') && !win32.isAbsolute(rest);
}

interface Known {
  /** Undefined: the lookup failed. */
  version?: string;
  at: number;
}

export class UpdateFinder {
  private known = new Map<string, Known>();

  /**
   * The installed items with news (SPEC 3.13). `read` gets one small document; `failed` hears of a
   * lookup that did not work, which shows nothing.
   */
  async find(
    items: SetupItem[],
    report: CheckReport,
    deps: Parameters<typeof isOurs>[1],
    options: {
      read: ReadText;
      now: () => number;
      fresh: boolean;
      failed: (id: string, error: unknown) => void;
    },
  ): Promise<UpdateNews[]> {
    const results = new Map(report.results.map((result) => [result.id, result]));
    const news = await Promise.all(
      items.map(async (item): Promise<UpdateNews[]> => {
        const result = results.get(item.id);
        const installed = result?.foundVersion;
        if (!item.update || result?.status !== 'installed' || !plainVersion(installed)) return [];
        const latest = await this.newest(item, installed as string, options);
        if (!latest || !isNewer(latest, installed)) return [];
        return [
          {
            id: item.id,
            installed: plainVersion(installed) as string,
            latest,
            ours: isOurs(item, deps),
          },
        ];
      }),
    );
    return news.flat();
  }

  private async newest(
    item: SetupItem,
    installed: string,
    { read, now, fresh, failed }: Parameters<UpdateFinder['find']>[3],
  ) {
    const spec = item.update as UpdateSpec;
    const key = `${item.id} ${majorFor(spec, installed) ?? ''}`;
    const known = this.known.get(key);
    const keep = fresh || !known?.version ? AGAIN_MS : KEEP_MS;
    if (known && now() - known.at < keep) return known.version;
    let version: string | undefined;
    try {
      version = await newestVersion(spec, installed, read);
    } catch (error) {
      failed(item.id, error);
    }
    this.known.set(key, { version, at: now() });
    return version;
  }
}
