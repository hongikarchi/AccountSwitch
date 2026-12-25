#!/usr/bin/env node
// Reads one key or site login the user entered in AccountSwitch's 키 tab.
//
//   node secret.mjs get <NAME>                   a key's value, exactly, no newline
//   node secret.mjs get <NAME> id|password|site  a site login's field
//   node secret.mjs list                         names, kinds and sites; never a value
//   node secret.mjs run [--cloudflare <project>] <NAME>[=<ENV>]... -- <program> [args...]
//                                                the program with each key as an environment
//                                                variable (its name, or <ENV>); nothing is printed
//   node secret.mjs set <NAME>                   saves a key from standard input through the
//                                                running AccountSwitch (it stays the one writer)
//   node secret.mjs remove <NAME>                deletes an entry through the running AccountSwitch
//   node secret.mjs gh-secret [--cloudflare <project>] <NAME>[=<SECRET>]... --repo <owner/repo>
//                                                puts each key into that repository's GitHub
//                                                Actions secrets through gh, on standard input
//   node secret.mjs cloudflare-account [<project>]
//                                                the account_id of the project's wrangler config
//   node secret.mjs cloudflare-token [<project>] the name of the stored CLOUDFLARE_API_TOKEN_<X>
//                                                that is a token of that account (asks Cloudflare)
//
// --cloudflare <project>: CLOUDFLARE_API_TOKEN from the token of the project's account and
// CLOUDFLARE_ACCOUNT_ID from the project (SPEC 8.4, #209).
//
// Exit codes: 0 done, 1 not there (or refused), 2 usage, 3 the store cannot be read or unlocked.
// Messages go to standard error and never hold a value. Node only, Windows and macOS.
//
// The file is AccountSwitch's `secrets.json` in its data folder: names in plain JSON, values
// sealed with AES-256-GCM under one key per store, the key protected for this user by the OS
// (Windows DPAPI current-user, or the macOS login keychain). Format: AccountSwitch SPEC 8.2.
//
// Test stand-ins: ACCOUNTSWITCH_SECRET_POWERSHELL, ACCOUNTSWITCH_SECRET_SECURITY,
// ACCOUNTSWITCH_SECRET_GH (a .mjs runs through Node), ACCOUNTSWITCH_SECRET_CLOUDFLARE_API (the API's
// base address).

import { execFile, spawn, spawnSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const AAD = 'accountswitch-secret-v1';
const ENTROPY = 'AccountSwitch secret store';
const SERVICE = 'accountswitch-secret-store';
const WHERE = 'AccountSwitch의 키 탭';

/** Thrown by fail and caught once at the end: exiting while fetch is open crashes Node on Windows. */
class Exit extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function fail(code, message) {
  throw new Exit(code, message);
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
    'usage: secret.mjs get <NAME> [id|password|site] | list' +
      ' | run [--cloudflare <project>] <NAME>[=<ENV>]... -- <program> [args...]' +
      ' | set <NAME> (value on standard input) | remove <NAME>' +
      ' | gh-secret [--cloudflare <project>] <NAME>[=<SECRET>]... --repo <owner/repo>' +
      ' | cloudflare-account [<project>] | cloudflare-token [<project>]',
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

/** Port, token and process of the app, from the file it leaves at each start. */
function launch() {
  let file;
  try {
    file = JSON.parse(readFileSync(join(dataFolder(), 'launch.json'), 'utf8'));
  } catch (error) {
    if (['EACCES', 'EPERM'].includes(error.code))
      fail(
        1,
        "secret-store: this user may not read AccountSwitch's data folder. Run this as the user who opened AccountSwitch.",
      );
    return undefined;
  }
  // Exactly what the app writes: no other host, no name to look up, nothing else in the address.
  const [, port, token] = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/#([\w-]+)$/.exec(file?.url) ?? [];
  if (!token || Number(port) > 65535 || !Number.isInteger(file.pid) || file.pid < 1)
    return undefined;
  return { port: Number(port), token, pid: file.pid };
}

/**
 * Whether that process is this user's and is the one listening on the port. After a crash the file
 * stays, and another program can get the port or the process number. The account-switch skill's
 * `account.mjs` asks the same way (ADR-043).
 */
async function listening(pid, port) {
  try {
    process.kill(pid, 0); // Signal 0 only asks; another user's process refuses.
  } catch {
    return false;
  }
  const windows = process.platform === 'win32';
  const [program, args] = windows
    ? [`${process.env.SystemRoot}\\System32\\netstat.exe`, ['-ano', '-p', 'TCP']]
    : [
        '/usr/sbin/lsof',
        ['-nP', '-a', '-p', String(pid), `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t'],
      ];
  // A missing program is an error in the answer; one that may not run can also throw at once.
  const out = await new Promise((resolve, reject) =>
    // netstat lists every connection of the computer, which can pass the usual 1 MiB.
    execFile(
      program,
      args,
      { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  ).catch(() => '');
  // netstat's word for the state is translated; a listener is the line with no other end.
  const line = windows
    ? new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s.*\\s${pid}\\s*$`, 'm')
    : new RegExp(`^${pid}$`, 'm');
  return line.test(out);
}

/**
 * Sends one write to the running AccountSwitch, with the launch link it leaves in its data folder
 * for a second start. The engine stays the one writer of the store, so nothing here seals or
 * writes it.
 */
async function engine(path, body, name) {
  const notRunning = () =>
    fail(
      1,
      'secret-store: AccountSwitch is not running, or it could not be told apart from another program. Ask the user to open it again, then try again.',
    );
  const { port, token, pid } = launch() ?? notRunning();
  // An agent of its own uses no proxy, whatever the environment says, and `request` follows no
  // redirect. The check comes after connecting and before the first byte: the process listened
  // before this connection was made and still does, so the other end is that process.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  agent.createConnection = (_options, done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('error', done);
    socket.once('connect', async () => {
      if (await listening(pid, port)) return done(null, socket);
      socket.destroy();
      done(new Error('Not the app'));
    });
  };
  const post = (to, data, cookie) =>
    new Promise((resolve, reject) =>
      request(
        {
          agent,
          host: '127.0.0.1',
          port,
          path: to,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: `http://127.0.0.1:${port}`,
            ...(cookie ? { Cookie: cookie } : {}),
          },
          signal: AbortSignal.timeout(120_000),
        },
        async (answer) => {
          try {
            let text = '';
            for await (const chunk of answer.setEncoding('utf8')) text += chunk;
            resolve({ status: answer.statusCode, headers: answer.headers, text });
          } catch (error) {
            reject(error);
          }
        },
      )
        .on('error', reject)
        .end(JSON.stringify(data)),
    );
  let answer;
  try {
    const session = await post('/api/v1/session', { token });
    const cookie = session.headers['set-cookie']?.[0].split(';')[0];
    if (session.status !== 200 || !cookie) notRunning();
    answer = await post(path, body, cookie);
  } catch (error) {
    if (error instanceof Exit) throw error;
    notRunning();
  }
  if (answer.status === 200) return;
  let code;
  try {
    code = JSON.parse(answer.text).code;
  } catch {}
  fail(
    code === 'INVALID_INPUT' ? 2 : 1,
    `secret-store: ${name}: ${SAVE_ERRORS[code] ?? code ?? 'AccountSwitch refused it.'}`,
  );
}

/** Standard input, with one line ending taken off. */
function readInput() {
  try {
    return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  } catch {
    return '';
  }
}

/** A per-account Cloudflare deploy token (SPEC 8.1, #209). */
const CLOUDFLARE_TOKEN = /^CLOUDFLARE_API_TOKEN_[A-Z0-9][A-Z0-9_]{0,42}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** The account_id of a project's wrangler config: the one place a project names its account. */
function projectAccount(folder) {
  for (const file of ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml']) {
    let text;
    try {
      text = readFileSync(join(folder, file), 'utf8');
    } catch {
      continue;
    }
    const ids = file.endsWith('.toml')
      ? [...text.split(/^\s*\[/m)[0].matchAll(/^\s*account_id\s*=\s*["']([^"']*)["']/gm)]
      : [...text.matchAll(/"account_id"\s*:\s*"([^"]*)"/g)];
    const distinct = [...new Set(ids.map((match) => match[1]))];
    if (!distinct.length) continue;
    if (distinct.length > 1 || !/^[0-9a-f]{32}$/.test(distinct[0]))
      fail(
        2,
        `secret-store: ${file} has more than one account_id, or one that is not 32 hexadecimal characters.`,
      );
    return distinct[0];
  }
  fail(
    1,
    'secret-store: the project names no Cloudflare account (no account_id in wrangler.jsonc, wrangler.json or wrangler.toml). Ask the user which account, then write it there.',
  );
}

/**
 * The stored token that belongs to an account: each CLOUDFLARE_API_TOKEN_<X> is asked of
 * Cloudflare's own check for account tokens, which only that account's tokens pass.
 */
async function tokenFor(data, key, accountId) {
  const api = (
    process.env.ACCOUNTSWITCH_SECRET_CLOUDFLARE_API || 'https://api.cloudflare.com/client/v4'
  ).replace(/\/$/, '');
  const candidates = data.entries.filter(
    (entry) => entry?.kind === 'key' && CLOUDFLARE_TOKEN.test(entry.name),
  );
  const found = [];
  let unreachable = 0;
  for (const entry of candidates) {
    const value = open(key, entry.name, 'value', entry.fields.value);
    try {
      const answer = await fetch(`${api}/accounts/${accountId}/tokens/verify`, {
        headers: { Authorization: `Bearer ${value}` },
      });
      const body = await answer.json().catch(() => ({}));
      if (answer.ok && body?.success === true && body?.result?.status === 'active')
        found.push({ name: entry.name, value });
    } catch {
      unreachable++;
    }
  }
  if (found.length > 1)
    fail(
      1,
      `secret-store: ${found.map((one) => one.name).join(', ')} are all tokens of this account. Ask the user to keep one in ${WHERE}.`,
    );
  if (!found.length)
    fail(
      1,
      unreachable
        ? 'secret-store: Cloudflare could not be reached to tell which token is for this account. Check the connection and try again.'
        : `secret-store: no token in ${WHERE} is for this project's Cloudflare account (${candidates.length} checked). Make one for that account (references/cloudflare.md) and save it as CLOUDFLARE_API_TOKEN_<ACCOUNT>.`,
    );
  return found[0];
}

/** `--cloudflare <project>` taken out of the arguments, and the plain pair it stands for. */
async function cloudflarePair(args, data, key) {
  const at = args.indexOf('--cloudflare');
  if (at < 0) return { rest: args, pair: [] };
  const folder = args[at + 1];
  if (!folder || folder.startsWith('--')) usage();
  const accountId = projectAccount(folder);
  const token = await tokenFor(data, key(), accountId);
  process.stderr.write(`secret-store: ${token.name} is the token of the project's account\n`);
  return {
    rest: [...args.slice(0, at), ...args.slice(at + 2)],
    pair: [
      { from: token.name, to: 'CLOUDFLARE_API_TOKEN', value: token.value },
      { from: 'the project', to: 'CLOUDFLARE_ACCOUNT_ID', value: accountId },
    ],
  };
}

/** `NAME` or `NAME=OTHER`: the stored entry and the name it is handed over as. */
function mapped(pairs, check, problem) {
  return pairs.map((pair) => {
    const [name, to = name, more] = pair.split('=');
    if (more !== undefined || !check(to)) fail(2, problem);
    return { name, to };
  });
}

/** Opens each mapped key; site logins are refused. */
function values(data, key, targets) {
  return targets.map(({ name, to }) => {
    const entry = entryOf(data, name);
    if (entry.kind !== 'key')
      fail(2, `secret-store: ${entry.name} is a site login; logins are only typed into the site.`);
    return { from: name, to, value: open(key(), entry.name, 'value', entry.fields.value) };
  });
}

async function main(command, rest) {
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
      if (part !== undefined)
        fail(2, `secret-store: ${name} is a key; ask for it without a field.`);
      field = 'value';
    } else if (entry.kind === 'login') {
      if (part === 'site') return void process.stdout.write(String(entry.site ?? ''));
      if (part !== 'id' && part !== 'password')
        fail(2, `secret-store: ${name} is a site login; ask for id, password or site.`);
      field = part;
    } else fail(3, `secret-store: ${name} has a kind this script does not know.`);
    if (typeof entry.fields?.[field] !== 'string')
      fail(1, `secret-store: ${name} has no ${field}.`);
    process.stdout.write(open(storeKey(data.key), name, field, entry.fields[field]));
  } else if (command === 'run') {
    const split = rest.indexOf('--');
    if (split < 0) usage();
    const data = readStore();
    const key = once(() => storeKey(data.key));
    const { rest: names, pair } = await cloudflarePair(rest.slice(0, split), data, key);
    const [program, ...args] = rest.slice(split + 1);
    if ((!names.length && !pair.length) || !program) usage();
    const given = [
      ...pair,
      ...values(
        data,
        key,
        mapped(
          names,
          (to) => ENV_NAME.test(to),
          'secret-store: an environment name has letters, digits and _.',
        ),
      ),
    ];
    const env = { ...process.env };
    for (const { to, value } of given) env[to] = value;
    // No shell: nothing in the arguments is parsed again. On Windows the program is an .exe.
    const child = spawn(program, args, { env, stdio: 'inherit' });
    await new Promise((resolve) => {
      child.on('error', () => {
        process.stderr.write(`secret-store: cannot start ${program}. On Windows use an .exe.\n`);
        process.exitCode = 2;
        resolve();
      });
      child.on('close', (code, signal) => {
        process.exitCode = code ?? (signal ? 1 : 0);
        resolve();
      });
    });
  } else if (command === 'set' || command === 'remove') {
    const [name, extra] = rest;
    if (!name || extra !== undefined) usage();
    // Checked here so a value given as the name by mistake is never sent or printed.
    if (!NAME.test(name)) fail(2, 'secret-store: that is not an entry name (A-Z, 0-9, _).');
    if (command === 'remove') {
      await engine('/api/v1/secrets/remove', { name }, name);
      return void process.stdout.write(`removed ${name}\n`);
    }
    const value = readInput();
    if (!value) fail(2, 'secret-store: give the value on standard input, never as an argument.');
    await engine('/api/v1/secrets', { name, kind: 'key', value }, name);
    process.stdout.write(`saved ${name}\n`);
  } else if (command === 'cloudflare-account') {
    if (rest.length > 1) usage();
    process.stdout.write(projectAccount(rest[0] ?? '.') + '\n');
  } else if (command === 'cloudflare-token') {
    if (rest.length > 1) usage();
    const data = readStore();
    const accountId = projectAccount(rest[0] ?? '.');
    process.stdout.write((await tokenFor(data, storeKey(data.key), accountId)).name + '\n');
  } else if (command === 'gh-secret') {
    const at = rest.indexOf('--repo');
    const repo = at < 0 ? '' : (rest[at + 1] ?? '');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) usage();
    const data = readStore();
    const key = once(() => storeKey(data.key));
    const { rest: pairs, pair } = await cloudflarePair(
      [...rest.slice(0, at), ...rest.slice(at + 2)],
      data,
      key,
    );
    if (!pairs.length && !pair.length) usage();
    const targets = mapped(
      pairs,
      (to) => /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(to) && !/^GITHUB_/i.test(to),
      'secret-store: a GitHub secret name has letters, digits and _, and does not start with GITHUB_.',
    );
    const given = [...pair, ...values(data, key, targets)];
    const secrets = given.map((one) => one.value);
    const gh = process.env.ACCOUNTSWITCH_SECRET_GH || 'gh';
    const viaNode = /\.m?js$/i.test(gh);
    for (const { from, to, value } of given) {
      // The value only on gh's standard input, which gh reads when --body is not given.
      const result = spawnSync(
        viaNode ? process.execPath : gh,
        [...(viaNode ? [gh] : []), 'secret', 'set', to, '--app', 'actions', '--repo', repo],
        { input: value, encoding: 'utf8', windowsHide: true, timeout: 60_000 },
      );
      if (result.error)
        fail(
          1,
          'secret-store: cannot start gh. Install it from the 설치 tab and sign in with GitHub 연결.',
        );
      process.stderr.write(
        masked(String(result.stdout ?? '') + String(result.stderr ?? ''), secrets),
      );
      if (result.status !== 0)
        fail(1, `secret-store: ${to} was not set in ${repo} (gh ended with ${result.status}).`);
      process.stdout.write(`set ${to} in ${repo} from ${from}\n`);
    }
  } else usage();
}

/** A value made once, when first needed (unlocking the store asks the OS). */
function once(make) {
  let made;
  return () => (made ??= make());
}

try {
  const [command, ...rest] = process.argv.slice(2);
  await main(command, rest);
} catch (error) {
  if (!(error instanceof Exit)) throw error;
  process.stderr.write(error.message + '\n');
  process.exitCode = error.code;
}
