import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountProfiles } from './account-profiles.ts';
import { hasRoom, load, recent, type AccountUsageService } from './account-usage.ts';
import type { AutoSwitch } from './auto-switch.ts';

// SPEC 3.11, ADR-048: while the Claude account in use runs short, a small file says so. The
// account-switch skill's hook, low-usage.mjs, reads it before a prompt and has the AI tell the user.
// It is made from the numbers read last and asks nobody.

/** Percent of the 5-hour or the 7-day limit from which an account runs short. */
const LOW = 90;
const PROVIDER = 'claude-cli';

interface Options {
  /** AccountSwitch's data folder. */
  directory: string;
  profiles: AccountProfiles;
  usage: AccountUsageService;
  autoSwitch: Pick<AutoSwitch, 'failure'>;
  now?: () => number;
}

export class LowUsage {
  private options: Required<Options>;
  /** What the file holds; undefined until the one of an earlier start was replaced. */
  private written?: string;
  constructor(options: Options) {
    this.options = { now: Date.now, ...options };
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
      others: others
        .filter(
          (row) =>
            hasRoom(row, LOW, now) &&
            recent(row, now) &&
            !(row.loginEndsAt && Date.parse(row.loginEndsAt) <= now),
        )
        .sort((a, b) => load(a) - load(b))
        .map((row) => ({ name: nameOf(row.id), usedPercent: load(row) })),
    };
  }

  /** Writes the file, or takes it away. Never fails: a notice is not worth an error elsewhere. */
  update() {
    try {
      const low = this.low();
      const text = low ? JSON.stringify(low) : '';
      if (text === this.written) return;
      const folder = join(this.options.directory, 'low-usage');
      const file = join(folder, 'account.json');
      if (text) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(file + '.tmp', text, { mode: 0o600 });
        renameSync(file + '.tmp', file);
      } else rmSync(file, { force: true });
      this.written = text;
    } catch {
      // Windows, while the hook reads the file: the next look at the use tries again.
    }
  }
}
