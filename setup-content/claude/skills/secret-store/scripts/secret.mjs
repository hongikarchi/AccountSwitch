#!/usr/bin/env node
// Reads one key or site login the user entered in AccountSwitch's 키 tab.
//
//   node secret.mjs get <NAME>                   a key's value, exactly, no newline
//   node secret.mjs get <NAME> id|password|site  a site login's field (agent-use mark required)
//   node secret.mjs list                         names, kinds and sites; never a value
//   node secret.mjs run <NAME>... -- <program> [args...]
//                                                the program with each key as an environment
//                                                variable of its name; nothing is printed
//
// Exit codes: 0 done, 1 not there (or refused), 2 usage, 3 the store cannot be read or unlocked.
// Messages go to standard error and never hold a value. Node only, Windows and macOS.
//
// The file is AccountSwitch's `secrets.json` in its data folder: names in plain JSON, values
// sealed with AES-256-GCM under one key per store, the key protected for this user by the OS
// (Windows DPAPI current-user, or the macOS login keychain). Format: AccountSwitch SPEC 8.2.
//
// Test stand-ins: ACCOUNTSWITCH_SECRET_POWERSHELL, ACCOUNTSWITCH_SECRET_SECURITY (a .mjs runs
// through Node).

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
  const result = spawnSync(viaNode ? process.execPath : program, viaNode ? [program, ...args] : args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 30_000,
  });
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
    const out = call(program, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], sealed.sealed);
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(out)) key = Buffer.from(out, 'base64');
  } else if (sealed?.protection === 'macos-keychain' && /^[0-9a-f]{32}$/.test(sealed.account)) {
    const program = process.env.ACCOUNTSWITCH_SECRET_SECURITY || '/usr/bin/security';
    const out = call(program, ['find-generic-password', '-a', sealed.account, '-s', SERVICE, '-w'], '');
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
    'usage: secret.mjs get <NAME> [id|password|site] | list | run <NAME>... -- <program> [args...]',
  );

const [command, ...rest] = process.argv.slice(2);

if (command === 'list') {
  const data = readStore();
  const lines = data.entries
    .filter((entry) => NAME.test(entry?.name ?? ''))
    .map((entry) => [entry.name, entry.kind, entry.kind === 'login' ? (entry.site ?? '') : ''].join('\t'));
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
    if (entry.agentUse !== true)
      fail(1, `secret-store: ${name} is not marked for agent use. The user signs in to that site.`);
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
  child.on('error', () => fail(2, `secret-store: cannot start ${program}. On Windows use an .exe.`));
  child.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
} else usage();
