// Where the data lives, and how the 법제처 key is read.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This skill's folder (…/skills/law-db). */
export const SKILL_DIR = resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** Node 22.18 runs .ts files without a flag; node:sqlite needs no flag from 22.13. */
export const NODE_FLOOR = [22, 18];

export function nodeTooOld(version: string = process.versions.node): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major < NODE_FLOOR[0] || (major === NODE_FLOOR[0] && minor < NODE_FLOOR[1]);
}

/** The data folder: LAW_DB_DIR, else the usual per-user data place of the system. */
export function defaultDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): string {
  if (env.LAW_DB_DIR) return resolve(env.LAW_DB_DIR);
  if (platform === 'win32')
    return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'law-db');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'law-db');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'law-db');
}

/** The data folder must not be inside the skill: installing a new version replaces the skill's folder. */
export function checkDataDir(dir: string, skill: string = SKILL_DIR): void {
  const rel = relative(resolve(skill), resolve(dir));
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)))
    throw new Error(
      `자료 폴더가 스킬 폴더 안에 있습니다: ${dir}. 스킬을 새로 설치하면 지워지므로 다른 곳을 쓰세요 (LAW_DB_DIR).`,
    );
}

export interface Paths {
  root: string;
  raw: string;
  db: string;
  tiers: string;
  tables: string;
  tableIndex: string;
  work: string;
  calls: string;
  synonyms: string;
}

export function dataPaths(root: string): Paths {
  return {
    root,
    raw: join(root, 'raw'),
    db: join(root, 'law.sqlite'),
    tiers: join(root, 'tiers'),
    tables: join(root, 'tables'),
    tableIndex: join(root, 'tables', 'index.json'),
    work: join(root, 'work'),
    calls: join(root, 'calls.json'),
    synonyms: join(root, 'synonyms.json'),
  };
}

export class KeyMissing extends Error {}

/** Places of the secret-store reader: beside this skill, then the installed places. */
export function secretReaders(): string[] {
  return [
    join(SKILL_DIR, '..', 'secret-store', 'scripts', 'secret.mjs'),
    join(homedir(), '.claude', 'skills', 'secret-store', 'scripts', 'secret.mjs'),
    join(homedir(), '.agents', 'skills', 'secret-store', 'scripts', 'secret.mjs'),
  ];
}

/**
 * LAW_OC from the environment (set by `secret.mjs run LAW_OC -- …`), else read from the 키 tab
 * through the secret-store reader and kept in memory. Never printed.
 */
export function readKey(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LAW_OC) return env.LAW_OC;
  const reader = secretReaders().find((p) => existsSync(p));
  if (!reader)
    throw new KeyMissing(
      '키를 읽는 도구(secret-store 스킬)가 없습니다. AccountSwitch 설치 탭에서 AI 작업 설정의 설치를 누른 뒤 다시 하세요.',
    );
  const r = spawnSync(process.execPath, [reader, 'get', 'LAW_OC'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout) return r.stdout;
  if (r.status === 1)
    throw new KeyMissing(
      '법제처 키 LAW_OC가 없습니다. AccountSwitch → 키 탭에 LAW_OC(법제처 오픈API 신청 아이디, 이메일이면 @ 앞부분)를 넣어 주세요. 채팅에는 적지 마세요.',
    );
  if (r.status === 3)
    throw new KeyMissing('키 보관함을 열 수 없습니다. 키 탭에서 항목을 지우고 다시 넣어 주세요.');
  throw new KeyMissing(`키를 읽지 못했습니다 (secret-store 종료 코드 ${r.status}).`);
}
