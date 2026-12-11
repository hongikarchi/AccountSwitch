// Law abbreviations → official document keys, from `data/aliases.json`. An abbreviation followed by
// 시행령 or 시행규칙 resolves with the same suffix (`국토계획법시행령` → the decree's key).

import { readFileSync } from 'node:fs';
import { docKey, matchKey } from './text.ts';

const SUFFIXES = ['시행규칙', '시행령'];

export interface AliasFile {
  alias: Record<string, string[]>;
}

export function loadAliases(file: string): AliasFile {
  return JSON.parse(readFileSync(file, 'utf8')) as AliasFile;
}

export class Aliases {
  private readonly table = new Map<string, string>();

  constructor(data: AliasFile = { alias: {} }) {
    for (const [full, list] of Object.entries(data.alias)) {
      this.table.set(matchKey(full), docKey(full));
      for (const short of list) this.table.set(matchKey(short), docKey(full));
    }
  }

  /** The official document key for a name or abbreviation; the key of the input when unknown. */
  resolve(name: string): string {
    const key = matchKey(name);
    const direct = this.table.get(key);
    if (direct) return direct;
    for (const suffix of SUFFIXES) {
      if (!key.endsWith(suffix)) continue;
      const base = this.table.get(key.slice(0, -suffix.length));
      if (base) return base + suffix;
    }
    return docKey(name);
  }

  /** The official name when the input is an abbreviation (for searching 법제처), else the input. */
  officialName(name: string, data: AliasFile): string {
    const key = this.resolve(name);
    for (const full of Object.keys(data.alias)) if (docKey(full) === key) return full;
    for (const suffix of SUFFIXES) {
      if (!key.endsWith(suffix)) continue;
      for (const full of Object.keys(data.alias))
        if (docKey(full) === key.slice(0, -suffix.length)) return `${full} ${suffix}`;
    }
    return name.trim();
  }
}
