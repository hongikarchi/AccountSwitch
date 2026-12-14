#!/usr/bin/env node
// Moves a key that a web page shows once (Cloudflare's "token created" page) from ego lite into
// AccountSwitch's 키 tab, without the agent seeing it (SPEC 8.4, #202). The agent writes an
// ego-browser script that opens nothing new and calls `await egoSave(page, /<pattern>/)` on the
// page that shows the value. egoSave checks that the page is on --host, finds the one text or
// field value on the page that matches the whole pattern, and hands it to this script on ego's
// output under a random mark. This takes that line out, masks the value everywhere else, and
// saves it with `secret.mjs set`, which goes through the running AccountSwitch. Nothing goes
// into a file or onto a command line, and nothing of the value is printed.
//
//   node ego-save.mjs <NAME> --host <page host> <script file> [--ego <program>] [--ego-arg <arg>]...
//
// Exit codes: 0 saved; 1 not found, refused or not saved; 2 a usage mistake; ego's own when it
// failed.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findEgo } from './ego-fill.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const READER = path.join(HERE, 'secret.mjs');
const USAGE =
  'usage: node ego-save.mjs <NAME> --host <page host> <script file> [--ego <program>] [--ego-arg <arg>]...';

function fail(code, message) {
  process.stderr.write(`ego-save: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const out = { name: '', host: '', file: '', ego: '', egoArgs: [] };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--host') out.host = rest.shift() ?? '';
    else if (arg === '--ego') out.ego = rest.shift() ?? '';
    else if (arg === '--ego-arg') out.egoArgs.push(rest.shift() ?? '');
    else if (!out.name) out.name = arg;
    else if (!out.file) out.file = arg;
    else fail(2, USAGE);
  }
  if (!out.name || !out.host || !out.file) fail(2, USAGE);
  return out;
}

/** The helper put in front of the agent's script. The value leaves the page only through it. */
export function helper(host, mark) {
  return (
    `const EGO_SAVE_HOST = ${JSON.stringify(host)};\n` +
    `const EGO_SAVE_MARK = ${JSON.stringify(mark)};\n` +
    'async function egoSave(p, pattern) {\n' +
    '  const h = new URL(await p.url()).host.toLowerCase();\n' +
    '  if (h !== EGO_SAVE_HOST) throw new Error("ego-save: the page is on " + h + ", not " + EGO_SAVE_HOST);\n' +
    '  const source = pattern instanceof RegExp ? pattern.source : String(pattern);\n' +
    '  const found = await p.evaluate((src) => {\n' +
    '    const whole = new RegExp("^(?:" + src + ")$");\n' +
    '    const seen = new Set();\n' +
    '    const take = (text) => { const v = String(text ?? "").trim(); if (whole.test(v)) seen.add(v); };\n' +
    '    for (const el of document.querySelectorAll("input, textarea")) take(el.value);\n' +
    '    for (const el of document.querySelectorAll("body *")) if (!el.children.length) take(el.textContent);\n' +
    '    return [...seen];\n' +
    '  }, source);\n' +
    '  if (found.length !== 1) throw new Error("ego-save: " + found.length + " values on the page match the pattern, not exactly one");\n' +
    '  console.log(EGO_SAVE_MARK + JSON.stringify(found[0]));\n' +
    '  return true;\n' +
    '}\n'
  );
}

const real = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const isMain =
  Boolean(process.argv[1]) && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  // The name is not repeated: a value passed here by mistake must not be printed.
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(args.name))
    fail(2, 'that is not an entry name (A-Z, 0-9, _).');
  if (!/^[a-z0-9.-]+$/i.test(args.host))
    fail(2, 'the host is a name like dash.cloudflare.com, without https://');
  let script;
  try {
    script = readFileSync(args.file, 'utf8');
  } catch {
    fail(2, `cannot read ${args.file}`);
  }
  if (!script.includes('egoSave('))
    fail(2, 'the script must call await egoSave(page, /<pattern>/) on the page with the value');

  const ego = args.ego || findEgo();
  if (!ego)
    fail(1, 'ego-browser was not found: is ego lite installed and its first-run setup finished?');

  const mark = `EGO_SAVE_${randomBytes(12).toString('hex')}:`;
  const code = helper(args.host.toLowerCase(), mark) + script;
  const child = spawn(ego, [...args.egoArgs, 'nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [];
  const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('error', () => fail(1, `could not start ${ego}`));
  child.on('close', (status) => {
    // ego lite 0.6 prints the script's console.log on standard error, so the mark is looked for,
    // and its line dropped, on both outputs (#202, the first real run).
    const values = [];
    const withoutMarks = (text) =>
      text
        .split(/\r?\n/)
        .filter((line) => {
          const at = line.indexOf(mark);
          if (at < 0) return true;
          try {
            const value = JSON.parse(line.slice(at + mark.length));
            if (typeof value === 'string') values.push(value);
          } catch {}
          return false;
        })
        .join('\n');
    const kept = withoutMarks(Buffer.concat(out).toString('utf8'));
    const keptErr = withoutMarks(Buffer.concat(err).toString('utf8'));
    const mask = (text) => {
      let result = text;
      for (const value of values)
        for (const form of [JSON.stringify(value).slice(1, -1), value])
          if (form) result = result.split(form).join('***');
      return result;
    };
    process.stdout.write(mask(kept));
    process.stderr.write(mask(keptErr));
    if (status !== 0) fail(status ?? 1, 'ego ended with an error; nothing was saved');
    if (values.length !== 1)
      fail(1, `the script handed ${values.length} values, not one; nothing was saved`);
    const saved = spawnSync(process.execPath, [READER, 'set', args.name], {
      input: values[0],
      encoding: 'utf8',
    });
    process.stderr.write(mask(String(saved.stderr ?? '')));
    if (saved.status !== 0) process.exit(saved.status ?? 1);
    process.stdout.write(`ego-save: saved ${args.name} in the 키 tab\n`);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(code);
}
