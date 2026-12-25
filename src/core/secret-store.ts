import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DomainError } from './errors.ts';

// Keys and data-site logins that skills use (SPEC 8, ADR-026). One file in the data folder:
// names in plain JSON, every value sealed with AES-256-GCM under one key per store, and that key
// protected by the OS for the current user (Windows DPAPI, macOS login keychain).
//
// This is not account switching and not the setup wizard: it never holds a Claude, Codex, GitHub
// or AccountSwitch login, and nothing here logs, returns or sends a value of an entry. The key of
// SPEC 2.7 is no entry: it lies sealed in a file of its own (sealApart). The shipped reader,
// setup-content/claude/skills/secret-store/scripts/secret.mjs, reads the same format; the two are
// kept in step by tests/secret-store.test.mjs.

export type SecretKind = 'key' | 'login';

interface Known {
  name: string;
  kind: SecretKind;
  /** The row's plain Korean name. */
  title: string;
  /** What the title does not already say. */
  description: string;
  /** The page where the user gets the key or logs in, opened by the row's 열기. */
  url: string;
  site?: string;
}

const VWORLD_KEY_PAGE = 'https://www.vworld.kr/mypo/mypo_apiKey_i001.do';

/** Entries shipped with an explanation and no value (SPEC 8.1). */
export const KNOWN_SECRETS: readonly Known[] = [
  {
    name: 'VWORLD_KEY',
    kind: 'key',
    title: '브이월드 인증키',
    description: '브이월드에 로그인한 뒤 인증키 발급에서 받습니다.',
    url: VWORLD_KEY_PAGE,
  },
  {
    name: 'VWORLD_DOMAIN',
    kind: 'key',
    title: '브이월드 서비스 주소',
    description: '인증키를 받을 때 적은 주소입니다. 키가 그 주소에 묶여 있을 때만 넣습니다.',
    url: VWORLD_KEY_PAGE,
  },
  {
    name: 'DATA_GO_KR_KEY',
    kind: 'key',
    title: '공공데이터포털 인증키',
    description: '쓰려는 API를 활용 신청한 뒤 마이페이지에서 일반 인증키를 확인합니다.',
    url: 'https://www.data.go.kr/iim/main/mypageMain.do',
  },
  {
    name: 'NGII_LOGIN',
    kind: 'login',
    title: '국토정보플랫폼 로그인',
    site: 'https://map.ngii.go.kr',
    description: '자료를 내려받을 때 에이전트가 이 아이디로 대신 로그인합니다.',
    url: 'https://map.ngii.go.kr',
  },
  {
    name: 'LAW_OC',
    kind: 'key',
    title: '법제처 오픈API 인증값(OC)',
    description: '오픈API를 활용 신청한 아이디입니다. 이메일이면 @ 앞부분만 넣습니다.',
    url: 'https://open.law.go.kr',
  },
];

/**
 * A Cloudflare deploy token of one Cloudflare account, `CLOUDFLARE_API_TOKEN_<ACCOUNT>` (#209,
 * ADR-026 note of 2026-12-14): an account API token of that account only. The account's own
 * login, its Global API Key and the plain names of #202 stay refused for saving.
 */
export const CLOUDFLARE_TOKEN_NAME = /^CLOUDFLARE_API_TOKEN_([A-Z0-9][A-Z0-9_]{0,42})$/;

/** The row a per-account token gets, worked out from its name like a known entry. */
function cloudflareToken(name: string): Known | undefined {
  const account = CLOUDFLARE_TOKEN_NAME.exec(name)?.[1];
  if (!account) return undefined;
  return {
    name,
    kind: 'key',
    title: `Cloudflare 배포용 토큰 · ${account}`,
    description:
      '그 Cloudflare 계정의 API 토큰입니다. 권한은 Workers 스크립트 편집과 R2 저장소 편집만 줍니다.',
    url: 'https://dash.cloudflare.com/?to=/:account/api-tokens',
  };
}

const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const RESERVED_NAMES = [
  'ANTHROPIC_',
  'CLAUDE_',
  'OPENAI_',
  'CODEX_',
  'GITHUB_',
  'GH_',
  // Kept by wrangler and vercel themselves, through the 연결 rows (SPEC 8.7, ADR-029).
  'CLOUDFLARE_',
  'CF_',
  'VERCEL_',
  'ACCOUNTSWITCH_',
];
const RESERVED_HOSTS = [
  'claude.ai',
  'claude.com',
  'anthropic.com',
  'chatgpt.com',
  'openai.com',
  'github.com',
  'cloudflare.com',
  'vercel.com',
];
const FIELDS: Record<SecretKind, readonly string[]> = { key: ['value'], login: ['id', 'password'] };
const MAX_VALUE = 4096;
const HINT_FROM = 12;

const FILE = 'secrets.json';
const AAD = 'accountswitch-secret-v1';
const ENTROPY = 'AccountSwitch secret store';
const SERVICE = 'accountswitch-secret-store';
/** What a value kept apart is sealed as: no name of an entry (NAME), so neither opens as the other. */
const APART = 'apart';

type SealedKey =
  | { protection: 'dpapi-user'; sealed: string }
  | { protection: 'macos-keychain'; account: string };

/** A value of another file of the app, sealed under a store key of its own. */
export interface SealedApart {
  key: SealedKey;
  value: string;
}

interface StoredEntry {
  name: string;
  kind: SecretKind;
  description?: string;
  site?: string;
  /**
   * Written `true` on every login, and never read: saving a login in the 키 tab is the consent
   * (#151). Readers shipped before that refuse a login without it, so it stays in the file.
   */
  agentUse?: boolean;
  updatedAt: string;
  fields: Record<string, string>;
}

interface StoreFile {
  version: 1;
  key?: SealedKey;
  entries: StoredEntry[];
}

/** One row of the 키 tab. Never a value: at most the last characters of a long key. */
export interface SecretRow {
  name: string;
  kind: SecretKind;
  known: boolean;
  /** A known entry's Korean name; for the user's own, its description, else its name. */
  title: string;
  description: string;
  /** Known entries only: where to get the key or log in. */
  url?: string;
  site?: string;
  stored: boolean;
  hint?: string;
  updatedAt?: string;
}

export interface SecretList {
  supported: boolean;
  error?: string;
  entries: SecretRow[];
}

interface SaveInput {
  name: string;
  kind: SecretKind;
  description?: string;
  site?: string;
  value?: string;
  id?: string;
  password?: string;
}

export interface SecretStoreOptions {
  /** The data folder. */
  directory: string;
  /** Tests: another platform's protection. */
  platform?: NodeJS.Platform;
  /** Tests: the PowerShell to run (a `.mjs` runs through Node). */
  powershell?: string;
  /** Tests: the `security` program to run (a `.mjs` runs through Node). */
  security?: string;
}

/** A child program with input on its standard input; its error output is dropped, never logged. */
function run(program: string, args: string[], input: string) {
  const viaNode = /\.m?js$/i.test(program);
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(viaNode ? process.execPath : program, viaNode ? [program, ...args] : args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part: string) => (out += part));
    child.on('error', () => resolve({ code: null, out: '' }));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// Windows PowerShell's DPAPI, current-user scope. The key goes in and out through the pipes of
// that one process, as base64; the script holds no value, and an encoded command needs no quoting.
const READ_INPUT =
  '$v = [Console]::In.ReadToEnd(); if (-not $v) { $v = ($input | Out-String) }; $v = $v.Trim();';
const DPAPI = (call: 'Protect' | 'Unprotect') =>
  `Add-Type -AssemblyName System.Security; ${READ_INPUT} $e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${call}([Convert]::FromBase64String($v), $e, 'CurrentUser')))`;

function powershellProgram(override?: string) {
  if (override) return override;
  const windows = process.env.SystemRoot;
  return windows
    ? join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
}

async function dpapi(program: string, call: 'Protect' | 'Unprotect', base64: string) {
  const encoded = Buffer.from(DPAPI(call), 'utf16le').toString('base64');
  const { code, out } = await run(
    program,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    base64,
  );
  const answer = out.trim();
  if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(answer)) return undefined;
  return answer;
}

const HEX_KEY = /^[0-9a-f]{64}$/;

function seal(key: Buffer, name: string, field: string, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${AAD}\0${name}\0${field}`, 'utf8'));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open(key: Buffer, name: string, field: string, sealed: string) {
  const raw = Buffer.from(sealed, 'base64');
  if (raw.length < 29) throw new DomainError('SECRET_STORE_LOCKED');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${AAD}\0${name}\0${field}`, 'utf8'));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new DomainError('SECRET_STORE_LOCKED');
  }
}

function singleLine(value: unknown, trim: boolean) {
  if (typeof value !== 'string') throw new DomainError('SECRET_VALUE_INVALID');
  const text = trim ? value.trim() : value;
  if (!text || text.length > MAX_VALUE || /[\r\n]/.test(text))
    throw new DomainError('SECRET_VALUE_INVALID');
  return text;
}

function checkSite(site: unknown) {
  if (typeof site !== 'string' || site.length > 2048) throw new DomainError('SECRET_SITE_INVALID');
  let url: URL;
  try {
    url = new URL(site.trim());
  } catch {
    throw new DomainError('SECRET_SITE_INVALID');
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname)
    throw new DomainError('SECRET_SITE_INVALID');
  const host = url.hostname.toLowerCase();
  if (RESERVED_HOSTS.some((reserved) => host === reserved || host.endsWith('.' + reserved)))
    throw new DomainError('SECRET_SITE_RESERVED');
  return url.href.replace(/\/$/, '');
}

/** Whether a name may be an entry; the same check the page makes before sending. */
export function checkName(name: unknown) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new DomainError('SECRET_NAME_INVALID');
  if (!CLOUDFLARE_TOKEN_NAME.test(name) && RESERVED_NAMES.some((prefix) => name.startsWith(prefix)))
    throw new DomainError('SECRET_NAME_RESERVED');
  return name;
}

export class SecretStore {
  private readonly file: string;
  private readonly directory: string;
  private readonly platform: NodeJS.Platform;
  private readonly powershell: string;
  private readonly security: string;
  private cached?: { id: string; key: Buffer };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: SecretStoreOptions) {
    this.directory = options.directory;
    this.file = join(options.directory, FILE);
    this.platform = options.platform ?? process.platform;
    this.powershell = powershellProgram(options.powershell);
    // The absolute path, never one found on PATH: the reader runs the same program, so the
    // keychain item it reads was written by a program it trusts and asks nothing.
    this.security = options.security ?? '/usr/bin/security';
  }

  get supported() {
    return this.platform === 'win32' || this.platform === 'darwin';
  }

  /** The rows of the tab: the known entries in their order, then the user's by name. */
  async list(): Promise<SecretList> {
    if (!this.supported) return { supported: false, entries: rows([], new Map()) };
    let data: StoreFile;
    try {
      data = this.read();
    } catch (error) {
      return { supported: true, error: codeOf(error), entries: rows([], new Map()) };
    }
    const hints = new Map<string, string>();
    let error: string | undefined;
    const long = data.entries.filter(
      (entry) => entry.kind === 'key' && typeof entry.fields.value === 'string',
    );
    if (long.length && data.key) {
      try {
        const key = await this.unsealKey(data.key);
        for (const entry of long) {
          const value = open(key, entry.name, 'value', entry.fields.value!);
          if (value.length >= HINT_FROM) hints.set(entry.name, value.slice(-4));
        }
      } catch (failure) {
        error = codeOf(failure);
      }
    }
    return { supported: true, ...(error ? { error } : {}), entries: rows(data.entries, hints) };
  }

  /** Create or replace one whole entry. */
  save(input: SaveInput): Promise<SecretList> {
    return this.serial(async () => {
      if (!this.supported) throw new DomainError('SECRET_STORE_UNAVAILABLE');
      const entry = this.entryFrom(input);
      const data = this.read();
      const reuse = data.key && data.entries.length > 0;
      const key = reuse ? await this.unsealKey(data.key!) : randomBytes(32);
      if (!reuse) data.key = await this.sealKey(key, data.key);
      const fields: Record<string, string> = {};
      for (const [field, value] of Object.entries(entry.values))
        fields[field] = seal(key, entry.name, field, value);
      const stored: StoredEntry = {
        name: entry.name,
        kind: entry.kind,
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.site ? { site: entry.site } : {}),
        ...(entry.kind === 'login' ? { agentUse: true } : {}),
        updatedAt: new Date().toISOString(),
        fields,
      };
      data.entries = [...data.entries.filter((other) => other.name !== entry.name), stored];
      this.write(data);
      return this.list();
    });
  }

  /** Delete one entry; needs no key, so a store that cannot be unlocked can still be emptied. */
  remove(name: string): Promise<SecretList> {
    return this.serial(async () => {
      if (!this.supported) throw new DomainError('SECRET_STORE_UNAVAILABLE');
      // The shape only: an entry saved before its name was refused can still be deleted.
      if (typeof name !== 'string' || !NAME.test(name))
        throw new DomainError('SECRET_NAME_INVALID');
      const data = this.read();
      if (!data.entries.some((entry) => entry.name === name))
        throw new DomainError('SECRET_NOT_FOUND');
      data.entries = data.entries.filter((entry) => entry.name !== name);
      this.write(data);
      return this.list();
    });
  }

  /**
   * Seals a value for another file of the app, never `secrets.json` (SPEC 2.7). The system's
   * protection comes first, so a value that is given only once is not asked for in vain.
   */
  async sealApart(value: () => Promise<string>): Promise<SealedApart> {
    if (!this.supported) throw new DomainError('SECRET_STORE_UNAVAILABLE');
    const key = randomBytes(32);
    const sealed = await this.sealKey(key);
    try {
      return { key: sealed, value: seal(key, APART, 'value', await value()) };
    } catch (error) {
      await this.forgetApart({ key: sealed });
      throw error;
    }
  }

  async openApart(sealed: SealedApart) {
    return open(await this.unsealKey(sealed.key), APART, 'value', sealed.value);
  }

  /** Nothing of its key stays in the macOS keychain; on Windows the key was only in the file. */
  async forgetApart({ key }: Pick<SealedApart, 'key'>) {
    if (key.protection === 'macos-keychain' && this.platform === 'darwin')
      await run(this.security, ['delete-generic-password', '-a', key.account, '-s', SERVICE], '');
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  private entryFrom(input: SaveInput) {
    const name = checkName(input.name);
    const known = KNOWN_SECRETS.find((entry) => entry.name === name) ?? cloudflareToken(name);
    const kind = input.kind;
    if (kind !== 'key' && kind !== 'login') throw new DomainError('SECRET_VALUE_INVALID');
    if (known && known.kind !== kind) throw new DomainError('SECRET_KIND_FIXED');
    let description: string | undefined;
    if (!known && input.description !== undefined) {
      if (typeof input.description !== 'string') throw new DomainError('SECRET_VALUE_INVALID');
      description = input.description.trim();
      if (description.length > 200 || /[\r\n]/.test(description))
        throw new DomainError('SECRET_VALUE_INVALID');
    }
    if (kind === 'key')
      return { name, kind, description, values: { value: singleLine(input.value, true) } };
    const site = checkSite(input.site ?? known?.site);
    return {
      name,
      kind,
      description,
      site,
      values: { id: singleLine(input.id, true), password: singleLine(input.password, false) },
    };
  }

  private read(): StoreFile {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: [] };
      throw new DomainError('SECRET_STORE_UNREADABLE');
    }
    const data = parseFile(text);
    if (!data) throw new DomainError('SECRET_STORE_UNREADABLE');
    return data;
  }

  private write(data: StoreFile) {
    mkdirSync(this.directory, { recursive: true });
    const temporary = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch {
      rmSync(temporary, { force: true });
      throw new DomainError('SECRET_STORE_UNREADABLE');
    }
  }

  private async sealKey(key: Buffer, previous?: SealedKey): Promise<SealedKey> {
    if (this.platform === 'win32') {
      const sealed = await dpapi(this.powershell, 'Protect', key.toString('base64'));
      if (!sealed) throw new DomainError('SECRET_STORE_UNAVAILABLE');
      const result: SealedKey = { protection: 'dpapi-user', sealed };
      this.remember(result, key);
      return result;
    }
    // The same account again when there was one, so a renewed key leaves no stray item behind.
    const account =
      previous?.protection === 'macos-keychain' && /^[0-9a-f]{32}$/.test(previous.account)
        ? previous.account
        : randomBytes(16).toString('hex');
    // `security -i` takes its command from standard input, so the key is on no command line; hex
    // and the fixed names hold nothing its command reader could take for syntax.
    const command = `add-generic-password -U -a ${account} -s ${SERVICE} -l ${SERVICE} -w ${key.toString('hex')}\n`;
    await run(this.security, ['-i'], command);
    const result: SealedKey = { protection: 'macos-keychain', account };
    this.cached = undefined;
    const back = await this.unsealKey(result).catch(() => undefined);
    if (!back || !back.equals(key)) throw new DomainError('SECRET_STORE_UNAVAILABLE');
    return result;
  }

  private async unsealKey(sealed: SealedKey): Promise<Buffer> {
    const id = JSON.stringify(sealed);
    if (this.cached?.id === id) return this.cached.key;
    let key: Buffer | undefined;
    if (sealed.protection === 'dpapi-user' && this.platform === 'win32') {
      const answer = await dpapi(this.powershell, 'Unprotect', sealed.sealed);
      key = answer ? Buffer.from(answer, 'base64') : undefined;
    } else if (sealed.protection === 'macos-keychain' && this.platform === 'darwin') {
      const { code, out } = await run(
        this.security,
        ['find-generic-password', '-a', sealed.account, '-s', SERVICE, '-w'],
        '',
      );
      const hex = out.trim();
      key = code === 0 && HEX_KEY.test(hex) ? Buffer.from(hex, 'hex') : undefined;
    }
    if (!key || key.length !== 32) throw new DomainError('SECRET_STORE_LOCKED');
    this.remember(sealed, key);
    return key;
  }

  private remember(sealed: SealedKey, key: Buffer) {
    this.cached = { id: JSON.stringify(sealed), key };
  }
}

function codeOf(error: unknown) {
  return error instanceof DomainError ? error.code : 'SECRET_STORE_UNREADABLE';
}

/** The file, or undefined when it is not one this version writes. */
function parseFile(text: string): StoreFile | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== 'object') return undefined;
  const file = data as Partial<StoreFile>;
  if (file.version !== 1 || !Array.isArray(file.entries)) return undefined;
  const key = file.key as SealedKey | undefined;
  // Sealed values without their key could never be read again, and a new key would hide that.
  if (file.entries.length && !key) return undefined;
  if (
    key !== undefined &&
    !(key?.protection === 'dpapi-user' && typeof key.sealed === 'string') &&
    !(key?.protection === 'macos-keychain' && typeof key.account === 'string')
  )
    return undefined;
  for (const entry of file.entries) {
    if (
      !entry ||
      typeof entry.name !== 'string' ||
      !NAME.test(entry.name) ||
      (entry.kind !== 'key' && entry.kind !== 'login') ||
      !entry.fields ||
      typeof entry.fields !== 'object' ||
      FIELDS[entry.kind].some((field) => typeof entry.fields[field] !== 'string')
    )
      return undefined;
  }
  return { version: 1, ...(key ? { key } : {}), entries: file.entries };
}

function rows(entries: StoredEntry[], hints: Map<string, string>): SecretRow[] {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const row = (name: string, known?: Known): SecretRow => {
    const entry = byName.get(name);
    known ??= cloudflareToken(name);
    const shipped = !!known && KNOWN_SECRETS.includes(known);
    const kind = known?.kind ?? entry!.kind;
    const site = entry?.site ?? known?.site;
    const hint = hints.get(name);
    const description = known?.description ?? entry?.description ?? '';
    return {
      name,
      kind,
      known: shipped,
      title: known?.title ?? (description || name),
      description,
      ...(known?.url ? { url: known.url } : {}),
      ...(site ? { site } : {}),
      stored: !!entry,
      ...(hint ? { hint } : {}),
      ...(entry ? { updatedAt: entry.updatedAt } : {}),
    };
  };
  const knownNames = new Set(KNOWN_SECRETS.map((entry) => entry.name));
  return [
    ...KNOWN_SECRETS.map((known) => row(known.name, known)),
    ...entries
      .filter((entry) => !knownNames.has(entry.name))
      .map((entry) => entry.name)
      .sort()
      .map((name) => row(name)),
  ];
}
