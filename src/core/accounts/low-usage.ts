import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountIds, type AccountProfiles } from './account-profiles.ts';
import { hasRoom, load, type AccountUsage, type AccountUsageService } from './account-usage.ts';
import type { AutoSwitch } from './auto-switch.ts';

// SPEC 3.11, ADR-048: while the Claude account in use runs short, a small file says so. The
// account-switch skill's hook, low-usage.mjs, reads it before a prompt and has the AI tell the user.
// It is made from the numbers read last. The hook leaves a sign of each prompt, and by it the account
// in use is read when nothing else does (SPEC 2.3).

/** Percent of the 5-hour or the 7-day limit from which an account runs short. */
const LOW = 90;
/** Percent below which another account has room. */
const ROOM = 80;
/** How old the last numbers are before a prompt has them read, and how often it can. */
const READ_MS = 5 * 60_000;
const PROVIDER = 'claude-cli';

interface Options {
  /** AccountSwitch's data folder. */
  directory: string;
  profiles: AccountProfiles;
  usage: AccountUsageService;
  autoSwitch: Pick<AutoSwitch, 'failure'>;
  /** Whether the notice is on: our hook is in Claude Code's settings. */
  on: () => boolean;
  now?: () => number;
}

const isPast = (time: string | null | undefined, now: number) => !!time && Date.parse(time) <= now;

interface Room {
  /** When the numbers were read; missing when they are not known. */
  checkedAt?: string;
  /** Of the fuller limit; missing when what was used has refilled since. */
  usedPercent?: number;
}
function roomOf(row: AccountUsage | undefined, now: number): Room {
  const limits = [row?.session, row?.weekly].filter((window) => window !== undefined);
  if (!row || !limits.length) return {};
  const open = limits.filter((window) => !isPast(window.resetsAt, now));
  const usedPercent = Math.max(0, ...open.map((window) => window.percent));
  return {
    checkedAt: row.checkedAt,
    ...(usedPercent || open.length === limits.length ? { usedPercent } : {}),
  };
}

export class LowUsage {
  private options: Required<Options>;
  /** What the file holds; undefined until the one of an earlier start was replaced. */
  private written?: string;
  private folder: string;
  /** When a prompt last had the use read, also when that failed. */
  private readAt?: number;
  constructor(options: Options) {
    this.options = { now: Date.now, ...options };
    this.folder = join(options.directory, 'low-usage');
  }

  /** Every minute: the reading a prompt gives cause for, and then the file. */
  async look() {
    await this.read().catch(() => {});
    this.update();
  }

  private async read() {
    const { profiles, usage, on } = this.options;
    const sign = join(this.folder, 'prompt');
    const prompted = statSync(sign, { throwIfNoEntry: false })?.mtimeMs;
    if (!prompted) return;
    rmSync(sign, { force: true });
    const now = this.options.now();
    const id = profiles.selected(PROVIDER);
    const last = usage.cached(PROVIDER).find((row) => row.id === id)?.checkedAt;
    const within = (time = NaN) => Math.abs(now - time) < READ_MS;
    if (!within(prompted) || within(this.readAt) || within(Date.parse(last ?? ''))) return;
    // Auto switch reads by itself, and no reading of a prompt may be what it goes by.
    if (usage.settings().autoSwitch || !on()) return;
    this.readAt = now;
    await usage.get(PROVIDER, id);
  }

  /** The account in use and those with room, or undefined when there is nothing to tell. */
  private low() {
    const { profiles, usage, autoSwitch } = this.options;
    const now = this.options.now();
    const rows = usage.cached(PROVIDER);
    const id = profiles.selected(PROVIDER);
    const current = rows.find((row) => row.id === id);
    if (!current?.signedIn) return;
    const limits = [
      { limit: 'fiveHour', window: current.session },
      { limit: 'sevenDay', window: current.weekly },
    ].flatMap(({ limit, window }) =>
      window?.resetsAt && window.percent >= LOW
        ? [{ limit, usedPercent: window.percent, resetsAt: window.resetsAt }]
        : [],
    );
    if (!limits.length) return;
    const others = rows.filter((row) => row !== current);
    const settings = usage.settings();
    // Auto switch sees to it by itself, unless its last try failed or it has nowhere to go.
    if (
      settings.autoSwitch &&
      autoSwitch.failure?.provider !== PROVIDER &&
      (load(current) < settings.threshold ||
        others.some((row) => hasRoom(row, settings.threshold, now)))
    )
      return;
    const data = profiles.list();
    const nameOf = (account: string) =>
      data.profiles.find((profile) => profile.id === account)?.label ??
      data.defaultLabels?.[PROVIDER] ??
      '기본 계정';
    return {
      pid: process.pid,
      id,
      name: nameOf(id),
      checkedAt: current.checkedAt,
      limits,
      others: accountIds(data, PROVIDER)
        .filter((account) => account !== id)
        .map((account) => ({ account, row: others.find((row) => row.id === account) }))
        .filter(
          ({ row }) =>
            !row ||
            (row.signedIn && row.error !== 'LOGIN_EXPIRED' && !isPast(row.loginEndsAt, now)),
        )
        .map(({ account, row }) => ({ name: nameOf(account), ...roomOf(row, now) }))
        .filter(({ usedPercent = 0 }) => usedPercent < ROOM)
        .sort((a, b) => (a.usedPercent ?? 0) - (b.usedPercent ?? 0)),
    };
  }

  /** Writes the file, or takes it away. Never fails: a notice is not worth an error elsewhere. */
  update() {
    try {
      mkdirSync(this.folder, { recursive: true }); // The hook leaves its sign in it.
      const low = this.low();
      const text = low ? JSON.stringify(low) : '';
      if (text === this.written) return;
      const file = join(this.folder, 'account.json');
      if (text) {
        writeFileSync(file + '.tmp', text, { mode: 0o600 });
        renameSync(file + '.tmp', file);
      } else rmSync(file, { force: true });
      this.written = text;
    } catch {
      // Windows, while the hook reads the file: the next look at the use tries again.
    }
  }
}
