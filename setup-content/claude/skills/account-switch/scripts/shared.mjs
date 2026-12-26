// What the account-switch skill's programs share: where AccountSwitch keeps its data, and how an
// account's name is shown.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export function dataFolder() {
  if (process.env.ACCOUNTSWITCH_DATA) return process.env.ACCOUNTSWITCH_DATA;
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'AccountSwitch');
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AccountSwitch');
}

/** Text of the app or a CLI with nothing in it that a terminal acts on. */
export const plain = (text) =>
  stripVTControlCharacters(String(text)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
/** The same with mail addresses masked: "so***@example.com". A quoted part is hidden whole. */
export const shown = (text) =>
  plain(text).replace(
    /((?:"(?:\\.|[^"\\])*"|[^\s@＠﹫"])+)([@＠﹫])(?=[^\s@＠﹫])/gu,
    (_, name, at) =>
      (name.includes('"') ? '' : name.slice(0, name.length > 3 ? 2 : 1)) + '***' + at,
  );
