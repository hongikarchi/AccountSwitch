import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { AccountProfiles } from '../accounts/account-profiles.ts';
import type { AccountUsage, AccountUsageService } from '../accounts/account-usage.ts';
import { DomainError } from '../errors.ts';
import type { SealedApart, SecretStore } from '../secret-store.ts';
import { sentName, usageReport, type UsageReport } from './usage-report.ts';

// Sends the use of this computer's accounts to the user's own page (SPEC 2.7, ADR-044), once the
// user connected it. The code, the key and the address never leave this file but in a call: a
// failed call becomes a state, and its own error, which names the address, is dropped.

const TURN_MS = 5 * 60_000;
const UNCHANGED_MS = 60 * 60_000;
const LONGEST_WAIT_MS = 24 * 60 * 60_000;
const CALL_MS = 15_000;

const stateSchema = z.object({
  version: z.literal(1),
  computer: z.string(),
  /** The address and the key, together. */
  sealed: z.custom<SealedApart>((it) => {
    const { key, value } = (it ?? {}) as Partial<SealedApart>;
    return !!key && typeof value === 'string';
  }),
  /** When the last report arrived, and the mark of what was in it. */
  sentAt: z.string().optional(),
  sent: z.string().optional(),
  /** The mark of the content the receiver last refused. */
  refused: z.string().optional(),
  problem: z.enum(['CUT_OFF', 'MOVED', 'REFUSED', 'UNSENT', 'LOCKED']).optional(),
  nextAt: z.number().optional(),
});
type State = z.infer<typeof stateSchema>;

/** Only connecting again helps: nothing more is sent. */
const stopped = (state: State) => state.problem === 'CUT_OFF' || state.problem === 'MOVED';

/** The same for reports that differ only in when they were made and read. */
function mark({ accounts }: UsageReport) {
  const content = accounts.map(({ checkedAt: _checkedAt, ...account }) => account);
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** `Retry-After` in milliseconds, given in seconds or as a date; 0 when it says neither. */
function waitOf(value: string | null, now: number) {
  const wait = /^\d+$/.test(value ?? '') ? Number(value) * 1000 : Date.parse(value ?? '') - now;
  return wait > 0 ? Math.min(wait, LONGEST_WAIT_MS) : 0;
}

interface Options {
  /** The data folder. */
  directory: string;
  secrets: Pick<SecretStore, 'sealApart' | 'openApart' | 'forgetApart'>;
  profiles: Pick<AccountProfiles, 'list'>;
  usage: Pick<AccountUsageService, 'all'>;
  now?: () => number;
  /** Tests: also a receiving server on `http://127.0.0.1`. */
  localHttp?: boolean;
}
export type UsageSenderOptions = Pick<Options, 'now' | 'localHttp'>;

export class UsageSender {
  private readonly options: Options & { now: () => number };
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();
  private calls = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private nextAt: number;
  private looking = false;
  private closed = false;

  constructor(options: Options) {
    this.options = { ...options, now: options.now ?? Date.now };
    this.file = join(options.directory, 'usage-report.json');
    this.nextAt = this.read()?.nextAt ?? 0;
  }

  /** What the page may know. */
  status() {
    const state = this.read();
    if (!state) return { connected: false };
    const { computer, sentAt, problem } = state;
    return { connected: true, computer, sentAt, problem };
  }

  /** Exchanges the one-time code for this computer's key. A failure leaves everything as it was. */
  async connect(input: { address: string; code: string; computer: string }) {
    const address = this.origin(input.address);
    const computer = sentName(input.computer);
    if (!computer || [...computer].length > 40) throw new DomainError('REPORT_COMPUTER_INVALID');
    await this.serial(async () => {
      const before = this.read();
      const sealed = await this.options.secrets.sealApart(async () => {
        const answer = await this.call(address, 'connect_computer', {
          body: { version: 1, code: input.code, computer },
        });
        const key = z.string().regex(/^[\x21-\x7e]{1,1024}$/);
        const given = z.object({ key }).safeParse(answer.data).data;
        if (given) return JSON.stringify({ address, key: given.key });
        if (answer.status === 400) throw new DomainError('REPORT_CODE_REFUSED');
        if (answer.status === 429) throw new DomainError('REPORT_TOO_MANY_TRIES');
        if (answer.redirect) throw new DomainError('REPORT_ADDRESS_MOVED');
        throw new DomainError('REPORT_NO_RECEIVER');
      });
      this.write({ version: 1, computer, sealed });
      if (before) await this.options.secrets.forgetApart(before.sealed);
      this.nextAt = 0;
    });
    void this.tick().catch(() => {});
    return this.status();
  }

  /** `told`: the receiver knows, or knew already. The connection here is gone either way. */
  async disconnect() {
    // A report on its way is given up, so nothing waits for it.
    this.calls.abort();
    this.calls = new AbortController();
    return this.serial(async () => {
      const state = this.read();
      if (!state) return { connected: false, told: true };
      const { status } = await this.callWithKey(state, 'disconnect_computer');
      rmSync(this.file, { force: true });
      await this.options.secrets.forgetApart(state.sealed);
      return { connected: false, told: status === 204 || status === 401 };
    });
  }

  /** One look: reads the use and sends it, when this computer is connected and its turn has come. */
  async tick() {
    const state = this.read();
    if (this.closed || this.looking || !state || stopped(state)) return;
    if (this.options.now() < this.nextAt) return;
    this.looking = true;
    try {
      const rows = await this.options.usage.all();
      await this.serial(() => this.send(rows));
    } finally {
      this.looking = false;
    }
  }

  start(intervalMs = 60_000) {
    this.timer = setInterval(() => void this.tick().catch(() => {}), intervalMs);
    this.timer.unref();
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    this.calls.abort();
    await this.queue;
  }

  private async send(rows: AccountUsage[]) {
    // Read again: the user may have disconnected while the numbers were read.
    const state = this.read();
    if (this.closed || !state || stopped(state)) return;
    const now = this.options.now();
    this.nextAt = now + TURN_MS;
    const report = usageReport(this.options.profiles.list(), rows, now);
    const content = mark(report);
    if (content === state.refused) {
      if (state.problem !== 'REFUSED') this.write({ ...state, problem: 'REFUSED' });
      return;
    }
    const recent = now - Date.parse(state.sentAt ?? '') < UNCHANGED_MS;
    if (content === state.sent && recent && !state.problem) return;
    const { status, redirect, retryAfter } = await this.callWithKey(state, 'report_usage', report);
    // Given up because the app quits: that is no problem to tell of.
    if (this.closed && !status) return;
    if (status === 429) this.nextAt = now + Math.max(TURN_MS, waitOf(retryAfter, now));
    const next = { ...state, nextAt: this.nextAt };
    if (status === 204)
      this.write({ ...next, sentAt: report.sentAt, sent: content, problem: undefined });
    else if (status === 400 || status === 413)
      this.write({ ...next, refused: content, problem: 'REFUSED' });
    else if (status === 401) this.write({ ...next, problem: 'CUT_OFF' });
    else if (redirect) this.write({ ...next, problem: 'MOVED' });
    else this.write({ ...next, problem: status === undefined ? 'LOCKED' : 'UNSENT' });
  }

  /** No `status`: the key could not be opened, and nothing was sent. */
  private async callWithKey(state: State, name: string, body?: unknown) {
    let opened: { address: string; key: string };
    try {
      opened = JSON.parse(await this.options.secrets.openApart(state.sealed));
    } catch {
      return { status: undefined, redirect: false, retryAfter: null };
    }
    return this.call(opened.address, name, { key: opened.key, body });
  }

  /** `status` 0: no answer. */
  private async call(
    address: string,
    name: string,
    { key, body }: { key?: string; body?: unknown },
  ) {
    try {
      const response = await fetch(`${address}/api/${name}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([this.calls.signal, AbortSignal.timeout(CALL_MS)]),
      });
      const { status } = response;
      // Only connecting is answered with something to read.
      const data: unknown = status === 200 ? await response.json() : undefined;
      if (status !== 200) await response.body?.cancel();
      return {
        status,
        redirect: status >= 300 && status < 400,
        retryAfter: response.headers.get('retry-after'),
        data,
      };
    } catch {
      return { status: 0, redirect: false, retryAfter: null };
    }
  }

  /** The origin of the address the user typed: the only place the code and the key go to. */
  private origin(text: string) {
    let url: URL | undefined;
    try {
      url = new URL(text.trim());
    } catch {
      /* Refused below. */
    }
    const local =
      this.options.localHttp && url?.protocol === 'http:' && url.hostname === '127.0.0.1';
    if (!url || (url.protocol !== 'https:' && !local) || url.username || url.password)
      throw new DomainError('REPORT_ADDRESS_INVALID');
    return url.origin;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => {});
    return next;
  }

  /** The connection; undefined when there is none, or none this version can read. */
  private read(): State | undefined {
    try {
      return stateSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return undefined;
    }
  }

  private write(state: State) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
