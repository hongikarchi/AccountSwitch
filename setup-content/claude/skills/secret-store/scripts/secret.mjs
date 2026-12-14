#!/usr/bin/env node
// Reads one key or site login the user entered in AccountSwitch's 키 tab.
//
//   node secret.mjs get <NAME>                   a key's value, exactly, no newline
//   node secret.mjs get <NAME> id|password|site  a site login's field
//   node secret.mjs list                         names, kinds and sites; never a value
//   node secret.mjs run <NAME>... -- <program> [args...]
//                                                the program with each key as an environment
//                                                variable of its name; nothing is printed
//   node secret.mjs set <NAME>                   saves a key from standard input through the
//                                                running AccountSwitch (it stays the one writer)
//   node secret.mjs gh-secret <NAME>[=<SECRET>]... --repo <owner/repo>
//                                                puts each key into that repository's GitHub
//                                                Actions secrets through gh, on standard input
//
// Exit codes: 0 done, 1 not there (or refused), 2 usage, 3 the store cannot be read or unlocked.
// Messages go to standard error and never hold a value. Node only, Windows and macOS.
//
// The file is AccountSwitch's `secrets.json` in its data folder: names in plain JSON, values
// sealed with AES-256-GCM under one key per store, the key protected for this user by the OS
// (Windows DPAPI current-user, or the macOS login keychain). Format: AccountSwitch SPEC 8.2.
//
// Test stand-ins: ACCOUNTSWITCH_SECRET_POWERSHELL, ACCOUNTSWITCH_SECRET_SECURITY,
// ACCOUNTSWITCH_SECRET_GH (a .mjs runs through Node).

import { spawn, spawnSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const AAD = 'accountswitch-secret-v1';
const ENTROPY = 'AccountSwitch secret store';
const SERVICE = 'accountswitch-secret-store';
const WHERE = 'AccountSwitch의 키 탭';

function fail(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

function dataFolder() {
  if (process.env.ACCOUNTSWITCH_DATA) return process.env.ACCOUNTSWITCH_DATA;
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'AccountSwitch');
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AccountSwitch');
}

function readStore() {
  let text;
  try {
    text = readFileSync(join(dataFolder(), 'secrets.json'), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, entries: [] };
    fail(3, `secret-store: cannot read the store file. Open ${WHERE} to check it.`);
  }
  try {
    const data = JSON.parse(text);
    if (data?.version === 1 && Array.isArray(data.entries)) return data;
  } catch {}
  fail(3, `secret-store: the store file is not one this script reads. Open ${WHERE}.`);
}

/** A program's output; a `.mjs` runs through Node. Its error output is dropped. */
function call(program, args, input) {
  const viaNode = /\.m?js$/i.test(program);
  const result = spawnSync(
    viaNode ? process.execPath : program,
    viaNode ? [program, ...args] : args,
    {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
    },
  );
  return result.status === 0 ? String(result.stdout).trim() : '';
}

function storeKey(sealed) {
  let key;
  if (sealed?.protection === 'dpapi-user' && typeof sealed.sealed === 'string') {
    const program =
      process.env.ACCOUNTSWITCH_SECRET_POWERSHELL ||
      (process.env.SystemRoot
        ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe');
    const script = `Add-Type -AssemblyName System.Security; $v = [Console]::In.ReadToEnd(); if (-not $v) { $v = ($input | Out-String) }; $v = $v.Trim(); $e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v), $e, 'CurrentUser')))`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const out = call(
      program,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      sealed.sealed,
    );
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(out)) key = Buffer.from(out, 'base64');
  } else if (sealed?.protection === 'macos-keychain' && /^[0-9a-f]{32}$/.test(sealed.account)) {
    const program = process.env.ACCOUNTSWITCH_SECRET_SECURITY || '/usr/bin/security';
    const out = call(
      program,
      ['find-generic-password', '-a', sealed.account, '-s', SERVICE, '-w'],
      '',
    );
    if (/^[0-9a-f]{64}$/.test(out)) key = Buffer.from(out, 'hex');
  }
  if (!key || key.length !== 32)
    fail(
      3,
      `secret-store: the store cannot be unlocked by this user on this PC. In ${WHERE}, delete the entries and enter them again.`,
    );
  return key;
}

function open(key, name, field, sealed) {
  try {
    const raw = Buffer.from(sealed, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${AAD}\0${name}\0${field}`, 'utf8'));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    fail(3, `secret-store: ${name} cannot be decrypted. In ${WHERE}, enter it again.`);
  }
}

const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
function entryOf(data, name) {
  // The argument is not repeated: a value passed here by mistake must not be printed.
  if (!NAME.test(name ?? '')) fail(2, 'secret-store: that is not an entry name (A-Z, 0-9, _).');
  const entry = data.entries.find((one) => one?.name === name);
  if (!entry) fail(1, `secret-store: ${name} is not stored. Ask the user to enter it in ${WHERE}.`);
  return entry;
}

const usage = () =>
  fail(
    2,
    'usage: secret.mjs get <NAME> [id|password|site] | list | run <NAME>... -- <program> [args...]' +
      ' | set <NAME> (value on standard input) | gh-secret <NAME>[=<SECRET>]... --repo <owner/repo>',
  );

/** A program's whole output with every form of each value replaced, so none is ever printed. */
function masked(text, values) {
  let out = text;
  for (const value of values)
    for (const form of [JSON.stringify(value).slice(1, -1), value])
      if (form) out = out.split(form).join('***');
  return out;
}

/** Plain lines for the engine's codes (SPEC 8.3); none holds a value. */
const SAVE_ERRORS = {
  SECRET_NAME_INVALID: 'that is not an entry name (A-Z, 0-9, _).',
  SECRET_NAME_RESERVED: 'that name is kept for an account login and cannot be stored.',
  SECRET_VALUE_INVALID: 'the value is empty, has a line break or is longer than 4096 characters.',
  SECRET_KIND_FIXED: 'that name is a site login; only keys are saved this way.',
  SECRET_STORE_UNREADABLE: `the store file cannot be read. Open ${WHERE}.`,
  SECRET_STORE_LOCKED: `the store cannot be unlocked. In ${WHERE}, delete the entries and enter them again.`,
  SECRET_STORE_UNAVAILABLE: 'there is no store on this platform.',
};

/**
 * Saves a key through the running AccountSwitch, with the launch link it leaves in its data
 * folder for a second start (readable by this user only, like the store). The engine stays the
 * one writer of the store, so nothing here seals or writes it. Answers what went wrong, or
 * nothing: exiting while fetch is open crashes Node on Windows, so the caller sets the code.
 */
async function saveKey(name, value) {
  const notRunning = {
    code: 1,
    message: 'secret-store: AccountSwitch is not running. Ask the user to open it, then try again.',
  };
  let link;
  try {
    link = new URL(JSON.parse(readFileSync(join(dataFolder(), 'launch.json'), 'utf8')).url);
  } catch {
    return notRunning;
  }
  const token = link.hash.slice(1);
  if (link.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(link.hostname) || !token)
    return notRunning;
  const origin = link.origin;
  const post = (path, data, cookie) =>
    fetch(new URL(path, origin), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(data),
      redirect: 'error',
    });
  let answer;
  try {
    const session = await post('/api/v1/session', { token });
    await session.text();
    const cookie = (session.headers.get('set-cookie') ?? '').split(';')[0];
    if (!session.ok || !cookie) return notRunning;
    answer = await post('/api/v1/secrets', { name, kind: 'key', value }, cookie);
  } catch {
    return notRunning;
  }
  const code = (await answer.json().catch(() => ({})))?.code;
  if (answer.ok) return undefined;
  return {
    code: code === 'INVALID_INPUT' ? 2 : 1,
    message: `secret-store: ${name} was not saved: ${SAVE_ERRORS[code] ?? code ?? 'AccountSwitch refused it.'}`,
  };
}

/** Standard input, with one line ending taken off. */
function readInput() {
  try {
    return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  } catch {
    return '';
  }
}

const [command, ...rest] = process.argv.slice(2);

if (command === 'list') {
  const data = readStore();
  const lines = data.entries
    .filter((entry) => NAME.test(entry?.name ?? ''))
    .map((entry) =>
      [entry.name, entry.kind, entry.kind === 'login' ? (entry.site ?? '') : ''].join('\t'),
    );
  process.stdout.write(lines.length ? lines.join('\n') + '\n' : '');
} else if (command === 'get') {
  const [name, part, extra] = rest;
  if (!name || extra !== undefined) usage();
  const data = readStore();
  const entry = entryOf(data, name);
  let field;
  if (entry.kind === 'key') {
    if (part !== undefined) fail(2, `secret-store: ${name} is a key; ask for it without a field.`);
    field = 'value';
  } else if (entry.kind === 'login') {
    if (part === 'site') {
      process.stdout.write(String(entry.site ?? ''));
      process.exit(0);
    }
    if (part !== 'id' && part !== 'password')
      fail(2, `secret-store: ${name} is a site login; ask for id, password or site.`);
    field = part;
  } else fail(3, `secret-store: ${name} has a kind this script does not know.`);
  if (typeof entry.fields?.[field] !== 'string') fail(1, `secret-store: ${name} has no ${field}.`);
  process.stdout.write(open(storeKey(data.key), name, field, entry.fields[field]));
} else if (command === 'run') {
  const split = rest.indexOf('--');
  const names = split < 0 ? [] : rest.slice(0, split);
  const [program, ...args] = split < 0 ? [] : rest.slice(split + 1);
  if (!names.length || !program) usage();
  const data = readStore();
  const entries = names.map((name) => entryOf(data, name));
  for (const entry of entries)
    if (entry.kind !== 'key')
      fail(2, `secret-store: ${entry.name} is a site login; logins are only typed into the site.`);
  const key = storeKey(data.key);
  const env = { ...process.env };
  for (const entry of entries) env[entry.name] = open(key, entry.name, 'value', entry.fields.value);
  // No shell: nothing in the arguments is parsed again. On Windows the program is an .exe.
  const child = spawn(program, args, { env, stdio: 'inherit' });
  child.on('error', () =>
    fail(2, `secret-store: cannot start ${program}. On Windows use an .exe.`),
  );
  child.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
} else if (command === 'set') {
  const [name, extra] = rest;
  if (!name || extra !== undefined) usage();
  const value = readInput();
  if (!value) fail(2, 'secret-store: give the value on standard input, never as an argument.');
  // Checked here so a value given as the name by mistake is never sent or printed.
  if (!NAME.test(name)) fail(2, 'secret-store: that is not an entry name (A-Z, 0-9, _).');
  const problem = await saveKey(name, value);
  if (problem) {
    process.stderr.write(problem.message + '\n');
    process.exitCode = problem.code;
  } else process.stdout.write(`saved ${name}\n`);
} else if (command === 'gh-secret') {
  const at = rest.indexOf('--repo');
  const repo = at < 0 ? '' : (rest[at + 1] ?? '');
  const pairs = at < 0 ? rest : [...rest.slice(0, at), ...rest.slice(at + 2)];
  if (!pairs.length || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) usage();
  const targets = pairs.map((pair) => {
    const [name, secret = name, more] = pair.split('=');
    if (
      more !== undefined ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(secret) ||
      /^GITHUB_/i.test(secret)
    )
      fail(
        2,
        'secret-store: a GitHub secret name has letters, digits and _, and does not start with GITHUB_.',
      );
    return { name, secret };
  });
  const data = readStore();
  const entries = targets.map(({ name }) => entryOf(data, name));
  for (const entry of entries)
    if (entry.kind !== 'key')
      fail(2, `secret-store: ${entry.name} is a site login; logins are only typed into the site.`);
  const key = storeKey(data.key);
  const values = entries.map((entry) => open(key, entry.name, 'value', entry.fields.value));
  const gh = process.env.ACCOUNTSWITCH_SECRET_GH || 'gh';
  const viaNode = /\.m?js$/i.test(gh);
  for (const [index, { name, secret }] of targets.entries()) {
    // The value only on gh's standard input, which gh reads when --body is not given.
    const result = spawnSync(
      viaNode ? process.execPath : gh,
      [...(viaNode ? [gh] : []), 'secret', 'set', secret, '--app', 'actions', '--repo', repo],
      { input: values[index], encoding: 'utf8', windowsHide: true, timeout: 60_000 },
    );
    if (result.error)
      fail(
        1,
        'secret-store: cannot start gh. Install it from the 설치 tab and sign in with GitHub 연결.',
      );
    process.stderr.write(masked(String(result.stdout ?? '') + String(result.stderr ?? ''), values));
    if (result.status !== 0)
      fail(1, `secret-store: ${secret} was not set in ${repo} (gh ended with ${result.status}).`);
    process.stdout.write(`set ${secret} in ${repo} from ${name}\n`);
  }
} else usage();
