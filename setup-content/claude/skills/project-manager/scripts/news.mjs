#!/usr/bin/env node
// Tells project-manager that a question waits for the user in this repository, and that it no
// longer does. Claude Code runs it as a hook (AccountSwitch SPEC 3.11, ADR-045); no agent does.
//
//   node news.mjs         the hook: the event on standard input; starts the relay and ends
//   node news.mjs relay   starts the sender and ends (macOS; on Windows cmd does it)
//   node news.mjs send    the sender: a process of its own, so no session waits for the network
//
// The relay is there because Claude Code, when a session closes, ends the processes its hooks
// started (measured with 2.1.358 on Windows). It finds them by their parent, and the sender's has
// ended before the hook does.
//
// Each of them ends itself at its limit, whatever it waits for.
//
// It always ends with 0 and prints nothing. What leaves the computer: the questions' short headers,
// the project's id, a time and made-up ids. Never a question's text, its choices or an answer.
//
// Test stand-in: ACCOUNTSWITCH_NEWS_LOCAL_HTTP=1 also takes a receiver on http://127.0.0.1.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOUR_MS = 60 * 60 * 1000;
/** Claude Code gives the hooks it waits for 5 seconds. */
const HOOK_MS = 4000;
/** The sender's: what it waits for, one after another, is no longer than this together. */
const SEND_MS = 60_000;
const GIT_MS = 10_000;
/** Longer than the 30 seconds secret.mjs gives the program it starts, so that one is not left. */
const KEY_MS = 35_000;
const CALL_MS = 5000;
const SCRIPT = fileURLToPath(import.meta.url);
/** Programs start from here: a `git.exe` lying in the session's folder must not be the one run. */
const HERE = dirname(SCRIPT);
/** Holds the receiver's list, and the open question of each session until it is settled. */
const FOLDER = join(dataFolder(), 'question-news');
const RECEIVER = join(FOLDER, 'receiver.json');

/** AccountSwitch's data folder, as the secret-store skill finds it. */
function dataFolder() {
  if (process.env.ACCOUNTSWITCH_DATA) return process.env.ACCOUNTSWITCH_DATA;
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'AccountSwitch');
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AccountSwitch');
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A header as it is sent: no word with a mail address, one line, 40 characters at most. */
const cleanHeader = (header) =>
  [
    ...String(header ?? '')
      .normalize('NFKC')
      .replace(/\S*@\S*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, 40)
    .join('') || '질문';

/** The event, as soon as it is whole: nobody promises that standard input is closed after it. */
async function readEvent() {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    try {
      return JSON.parse(input);
    } catch {
      // The rest is still to come.
    }
  }
}

/** The hook: notes the open question, or takes the note away, and hands the rest to the sender. */
async function hook() {
  const event = await readEvent();
  const session = sha256(event.session_id).slice(0, 32);
  const note = join(FOLDER, `${session}.json`);
  const sentAt = new Date().toISOString().replace('Z', '+00:00');
  const noted = readJson(note);
  if (event.hook_event_name === 'PreToolUse') {
    const { questions } = event.tool_input;
    if (event.tool_name !== 'AskUserQuestion' || !questions.length) return;
    const open = { id: `question:${session}:${event.tool_use_id}`, cwd: event.cwd };
    mkdirSync(FOLDER, { recursive: true });
    writeFileSync(note, JSON.stringify(open));
    const headers = questions.slice(0, 4).map((question) => cleanHeader(question?.header));
    // A host refused the one before, and Claude asked again in the same turn.
    const over = noted?.id === open.id ? undefined : noted?.id;
    return relay({ kind: 'asked', ...open, session, sentAt, headers, over });
  }
  // Every other event the switch registers ends the question: an answer, or what follows when it
  // was dismissed. Only an answer names its question.
  if (!noted || (event.tool_use_id && !noted.id.endsWith(`:${event.tool_use_id}`))) return;
  rmSync(note, { force: true });
  relay({ kind: 'settled', ...noted, session, sentAt });
}

/**
 * On Windows cmd is the relay: Node makes a detached process asleep and then wakes it, and one whose
 * maker is ended in between sleeps for good (ADR-045). cmd fills the two paths in between quotes, so
 * nothing in them is read as a command.
 */
function relay(news) {
  const windows = process.platform === 'win32';
  const start = '"start "" /b "%ACCOUNTSWITCH_NEWS_NODE%" "%ACCOUNTSWITCH_NEWS_SCRIPT%" send"';
  spawnSync(
    windows ? join(process.env.SystemRoot, 'System32', 'cmd.exe') : process.execPath,
    windows ? ['/d', '/s', '/c', start] : [SCRIPT, 'relay'],
    {
      cwd: HERE,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
      timeout: Math.max(1, Math.round(HOOK_MS - performance.now())),
      env: {
        ...process.env,
        // Not an argument: any user of the computer can list those.
        ACCOUNTSWITCH_NEWS: JSON.stringify(news),
        ACCOUNTSWITCH_NEWS_NODE: process.execPath,
        ACCOUNTSWITCH_NEWS_SCRIPT: SCRIPT,
      },
    },
  );
}

function startSender() {
  const options = { cwd: HERE, detached: true, windowsHide: true, stdio: 'ignore' };
  spawn(process.execPath, [SCRIPT, 'send'], options).unref();
}

/** `owner/name` in lower case from the https and ssh forms of an address; its user part is dropped. */
function repositoryOf(cwd) {
  const { stdout } = spawnSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], {
    cwd: HERE,
    encoding: 'utf8',
    windowsHide: true,
    timeout: GIT_MS,
  });
  const [, owner, name] =
    /^(?:(?:https?|ssh):\/\/[^/]+\/|[^/:]+:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
      String(stdout ?? '').trim(),
    ) ?? [];
  return name && `${owner}/${name}`.toLowerCase();
}

/** The receiver of the 키 tab, the only place an address is taken from. */
function readReceiver() {
  const reader = join(HERE, '..', '..', 'secret-store', 'scripts', 'secret.mjs');
  const { stdout } = spawnSync(process.execPath, [reader, 'get', 'PROJECT_MANAGER_NEWS'], {
    cwd: HERE,
    encoding: 'utf8',
    windowsHide: true,
    timeout: KEY_MS,
  });
  const text = String(stdout ?? '');
  const [, address, key] = /^(https?:\/\/[^\s/?#@\\]+)\/?#(news_[\w-]{43})$/.exec(text) ?? [];
  if (!key) return undefined;
  const local =
    process.env.ACCOUNTSWITCH_NEWS_LOCAL_HTTP && /^http:\/\/127\.0\.0\.1:\d+$/.test(address);
  return address.startsWith('https:') || local ? { address, key, id: sha256(text) } : undefined;
}

/** The answer when it is a 2xx. A refused key is noted, and not used again. */
async function call(receiver, path, body) {
  const response = await fetch(receiver.address + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${receiver.key}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(CALL_MS),
  });
  if (response.status === 401 || response.status === 403)
    writeFileSync(RECEIVER, JSON.stringify({ id: receiver.id, refused: true }));
  return response.ok ? response : undefined;
}

/** The receiver's projects, asked once an hour. */
async function projectsOf(receiver) {
  const known = readJson(RECEIVER);
  if (known?.id === receiver.id) {
    if (known.refused) return [];
    const age = Date.now() - known.readAt;
    if (age >= 0 && age < HOUR_MS) return known.projects;
  }
  const answer = await call(receiver, '/api/news_projects');
  if (!answer) return [];
  const { projects } = await answer.json();
  writeFileSync(RECEIVER, JSON.stringify({ id: receiver.id, readAt: Date.now(), projects }));
  return projects;
}

/** Notes of sessions that ended without a word; the receiver closes a question after a day too. */
function dropOldNotes() {
  for (const name of readdirSync(FOLDER)) {
    const file = join(FOLDER, name);
    // Another session may take its own away meanwhile.
    const written = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (file !== RECEIVER && Date.now() - written > 24 * HOUR_MS) rmSync(file, { force: true });
  }
}

async function send() {
  const { kind, id, cwd, session, sentAt, headers, over } = JSON.parse(
    process.env.ACCOUNTSWITCH_NEWS,
  );
  const repository = repositoryOf(cwd);
  if (!repository) return;
  const receiver = readReceiver();
  if (!receiver) return;
  const projects = await projectsOf(receiver);
  const listed = projects.find((entry) => entry.repository.toLowerCase() === repository);
  if (!listed) return;
  // Field by field, never a copy of the tool's input: a new field there cannot get out by itself.
  const { project } = listed;
  const base = { version: 1, project, session, sentAt };
  if (over) await call(receiver, '/api/send_news', { ...base, kind: 'settled', id: over });
  const questions = kind === 'asked' ? { questions: headers.map((header) => ({ header })) } : {};
  await call(receiver, '/api/send_news', { ...base, kind, id, ...questions });
}

const role = process.argv[2];
setTimeout(() => process.exit(0), role === 'send' ? SEND_MS : HOOK_MS).unref();
try {
  if (role === 'relay') startSender();
  else if (role === 'send') {
    await send();
    dropOldNotes();
  } else await hook();
} catch {
  // No network, no key, an answer of another form: the session is never told.
}
