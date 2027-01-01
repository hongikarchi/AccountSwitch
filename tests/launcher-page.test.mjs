import test from 'node:test';
import assert from 'node:assert/strict';
import {
  failureMessage,
  installedPrograms,
  paseoAnswerSchema,
  viaPaseo,
  shellReplySchema,
  statusSchema,
  typedFolder,
} from '../src/ui/launcher/launcher-logic.ts';
import { resetCoupons, showsSession, windowLabel } from '../src/ui/accounts/usage-logic.ts';

test('a typed path loses the spaces and quotes that copying leaves around it', () => {
  assert.equal(typedFolder('  "C:\\작업\\모델링"  '), 'C:\\작업\\모델링');
  assert.equal(typedFolder('C:\\작업 폴더'), 'C:\\작업 폴더');
  assert.equal(typedFolder('   '), '');
  assert.equal(typedFolder('""'), '');
});

test('every reason of SPEC 4 has its own plain sentence, and nothing unknown leaks through', () => {
  const reasons = [
    'CLI_UNAVAILABLE',
    'FOLDER_NOT_FOUND',
    'FOLDER_INVALID',
    'FOLDER_NETWORK',
    'LAUNCH_FAILED',
    'UNSUPPORTED_PLATFORM',
    'DIALOG_FAILED',
    'BUSY',
    'PASEO_UNAVAILABLE',
    'PASEO_FAILED',
  ];
  const sentences = reasons.map((reason) => failureMessage(reason, 'claude-cli'));
  assert.equal(new Set(sentences).size, reasons.length);
  for (const sentence of sentences) assert.match(sentence, /[가-힣]/);
  const unknown = failureMessage('SOMETHING_NEW', 'claude-cli');
  assert.doesNotMatch(unknown, /SOMETHING_NEW/);
  assert.equal(failureMessage('constructor', 'claude-cli'), unknown);
  assert.equal(failureMessage(undefined, 'claude-cli'), unknown);
});

test('a failure names the program of the button that was pressed', () => {
  for (const reason of ['CLI_UNAVAILABLE', 'LAUNCH_FAILED', 'SOMETHING_NEW']) {
    assert.match(failureMessage(reason, 'claude-cli'), /Claude Code/);
    assert.match(failureMessage(reason, 'codex-cli'), /Codex CLI/);
  }
  assert.equal(failureMessage('BUSY', 'claude-cli'), failureMessage('BUSY', 'codex-cli'));
  // Paseo 열기 has no program; its own failures name Paseo.
  assert.match(failureMessage('LAUNCH_FAILED'), /Paseo/);
  assert.match(failureMessage('SOMETHING_NEW'), /Paseo/);
});

test('only the failure the shell can send is understood', () => {
  const good = { type: 'launcher.failed', provider: 'codex-cli', reason: 'BUSY' };
  assert.equal(shellReplySchema.safeParse(good).success, true);
  // A failure of Paseo 열기 names no program.
  const paseo = { type: 'launcher.failed', reason: 'BUSY' };
  assert.equal(shellReplySchema.safeParse(paseo).success, true);
  const picked = { type: 'launcher.picked', folder: 'C:\\작업 폴더' };
  assert.equal(shellReplySchema.parse(picked).folder, 'C:\\작업 폴더');
  // A folder for a terminal names its program; the engine opens it (ADR-037).
  const forTerminal = { ...picked, provider: 'claude-cli' };
  assert.equal(shellReplySchema.parse(forTerminal).provider, 'claude-cli');
  const bad = [
    { ...picked, provider: 'other' },
    undefined,
    'launcher.failed',
    { type: 'launcher.failed' },
    { type: 'launcher.failed', provider: 'other', reason: 'BUSY' },
    { type: 'other', provider: 'codex-cli', reason: 'BUSY' },
    { type: 'launcher.picked' },
  ];
  for (const reply of bad) assert.equal(shellReplySchema.safeParse(reply).success, false);
});

test('the status says for each service whether its button can open', () => {
  const good = { platform: 'win32', installed: { 'claude-cli': true, 'codex-cli': false } };
  assert.equal(statusSchema.parse(good).installed['codex-cli'], false);
  assert.equal(statusSchema.safeParse({ platform: 'win32', installed: true }).success, false);
});

test('a usage line is named by the length the service reports', () => {
  assert.equal(windowLabel({ windowSeconds: 18000 }), '5시간');
  assert.equal(windowLabel({ windowSeconds: 604800 }), '7일');
  assert.equal(windowLabel({ windowSeconds: 1800 }), '30분');
  assert.equal(windowLabel({}), '한도');
  assert.equal(windowLabel(undefined), '한도');
});

test('an account with only a weekly window has no empty line above it', () => {
  for (const provider of ['claude-cli', 'codex-cli']) {
    const shows = (session, weekly) => showsSession({ provider, session, weekly });
    assert.equal(shows(undefined, { percent: 75 }), false);
    assert.equal(shows({ percent: 8 }, { percent: 75 }), true);
    // No answer yet, so nothing says the window does not exist.
    assert.equal(shows(undefined, undefined), true);
  }
});

test('saved resets show one day each, and say until when', () => {
  const at = (...time) => new Date(2027, 0, ...time).toISOString();
  const shown = (count, ...expiresAt) =>
    resetCoupons({ count, expiresAt }).map(({ text, label }) => [text, label]);
  assert.deepEqual(shown(1, at(10, 3)), [['1/10', '초기화 쿠폰, 1월 10일 오전 3시까지']]);
  assert.deepEqual(shown(2, at(10, 0, 20), at(24, 12)), [
    ['1/10', '초기화 쿠폰, 1월 10일 오전 12시까지'],
    ['1/24', '초기화 쿠폰, 1월 24일 오후 12시까지'],
  ]);
  // Several on one day, and some without a known end.
  assert.deepEqual(shown(5, at(10, 3), at(10, 23, 59), at(24, 15)), [
    ['1/10 ×2', '초기화 쿠폰 2장, 1월 10일 오전 3시까지'],
    ['1/24', '초기화 쿠폰, 1월 24일 오후 3시까지'],
    [undefined, '초기화 쿠폰 2장'],
  ]);
  assert.deepEqual(shown(1), [[undefined, '초기화 쿠폰 1장']]);
});

test('Paseo 열기 shows only when Paseo is found (SPEC 4.1)', () => {
  const status = { platform: 'win32', installed: { 'claude-cli': true, 'codex-cli': true } };
  assert.equal(viaPaseo({ ...status, paseo: true }), true);
  assert.equal(viaPaseo({ ...status, paseo: false }), false);
  assert.equal(viaPaseo(status), false);
  assert.equal(viaPaseo(undefined), false);
});

test('터미널 열기 offers only the installed programs, Claude first (SPEC 4)', () => {
  const both = { platform: 'win32', installed: { 'codex-cli': true, 'claude-cli': true } };
  assert.deepEqual(installedPrograms(both), ['claude-cli', 'codex-cli']);
  const gpt = { platform: 'win32', installed: { 'claude-cli': false, 'codex-cli': true } };
  assert.deepEqual(installedPrograms(gpt), ['codex-cli']);
  assert.deepEqual(installedPrograms(undefined), []);
});

test('the engine says whether Paseo showed an agent or needs the window brought forward', () => {
  assert.equal(paseoAnswerSchema.parse({ folder: 'C:\\x', shown: 'window' }).shown, 'window');
  assert.equal(paseoAnswerSchema.safeParse({ shown: 'other' }).success, false);
});
