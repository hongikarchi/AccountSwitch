// The 키 store in tests (SPEC 8.2): asked as the page asks it, and written without an engine, for the
// tests of the programs that only read it. Every value is made up.
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage, startEngine } from './engine/start-engine.mjs';

/** Stands in for `security` of macOS, so that a store works on any system. */
export const FAKE_SECURITY = fileURLToPath(new URL('./fake-security.mjs', import.meta.url));
const SERVICE = 'accountswitch-secret-store';
// The Node engine asks PowerShell for the DPAPI. In a scratch home that looks through every module of the
// computer, folder by folder, until it has found its own: on GitHub's for longer than the engine waits.
// So its own folder comes first. The other is named because PowerShell puts it first when it is not.
const PSModulePath = [
  `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
  `${process.env.ProgramFiles}\\WindowsPowerShell\\Modules`,
].join(';');

/**
 * The 키 tab of a started engine; `options` is what startEngine gets. What the engine refuses is
 * thrown, with its `status` and its `code`.
 */
export async function openStore(options) {
  const app = await startEngine({ ...options, env: { PSModulePath, ...options.env } });
  const ask = await openPage(app);
  const call = async (...request) => {
    const [status, answer] = await ask(...request);
    if (status !== 200) throw Object.assign(new Error(answer.code), { status, code: answer.code });
    return answer;
  };
  return {
    list: () => call('GET', '/api/v1/secrets'),
    save: (entry) => call('POST', '/api/v1/secrets', entry),
    remove: (name) => call('POST', '/api/v1/secrets/remove', { name }),
    log: app.log,
    close: app.close,
  };
}

/** One value as the file holds it: nonce, tag and what is sealed, for this name and field only. */
function seal(key, name, field, value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`accountswitch-secret-v1\0${name}\0${field}`));
  const body = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

/** The key as Windows holds it for this user only, sealed as the Node engine did it. */
function sealByPowerShell(key) {
  const script = `Add-Type -AssemblyName System.Security
    $key = [Convert]::FromBase64String('${key.toString('base64')}')
    $entropy = [Text.Encoding]::UTF8.GetBytes('AccountSwitch secret store')
    [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($key, $entropy, 'CurrentUser'))`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync(
    `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      env: { ...process.env, PSModulePath },
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  ).trim();
}

/**
 * Makes `directory` a data folder with these entries in its store, whose key is in the keychain of
 * fake-security.mjs in the file `keychain`, or without one sealed by Windows. An entry is what the
 * page would send.
 */
export function writeStore(directory, keychain, entries) {
  const key = randomBytes(32);
  const account = randomBytes(16).toString('hex');
  const stored = entries.map(({ name, kind, site, description, ...values }) => ({
    name,
    kind,
    ...(description ? { description } : {}),
    ...(site ? { site } : {}),
    ...(kind === 'login' ? { agentUse: true } : {}),
    updatedAt: '2026-01-02T03:04:05.678Z',
    fields: Object.fromEntries(
      Object.entries(values).map(([field, value]) => [field, seal(key, name, field, value)]),
    ),
  }));
  const held = keychain
    ? { protection: 'macos-keychain', account }
    : { protection: 'dpapi-user', sealed: sealByPowerShell(key) };
  const store = { version: 1, key: held, entries: stored };
  if (keychain)
    writeFileSync(keychain, JSON.stringify({ [`${SERVICE}/${account}`]: key.toString('hex') }));
  writeFileSync(join(directory, 'secrets.json'), JSON.stringify(store, null, 2) + '\n');
}
