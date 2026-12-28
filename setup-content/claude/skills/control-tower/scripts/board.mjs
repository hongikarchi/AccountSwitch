#!/usr/bin/env node
// Prints the control tower's board for the chat. SKILL.md, "The board", says what it is for.
// Reads board.md (the rows) and board.json (the order of projects and tabs) in the control tower's folder,
// sorts board.md in place and writes the time into it.
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const JOIN = '\u2060'; // no line break here
const EMPTY = '\u3164'; // a letter that shows nothing; the chat drops &nbsp; and pasted no-break spaces
const FIXED = ['프로젝트', '탭', 'PC'];

// Markdown's own rules: `\|` is a letter of the cell, and the last bar of a row may be missing.
const cells = (row) =>
  row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
const line = (list) => `| ${list.join(' | ')} |`;
const isRow = (text) => text.startsWith('|') && !/^\|\s*:?-+:?\s*\|/.test(text);

// Rough width in letters of the chat's font: a Korean letter 1, a Latin letter or digit two thirds, a space a third.
const width = (text) =>
  [...text].reduce((sum, c) => sum + (c === ' ' ? 1 / 3 : c.charCodeAt(0) < 0x1100 ? 2 / 3 : 1), 0);

export function printBoard(text, order, now) {
  const out = [];
  const saved = [];
  const lines = text
    .replace(/Last update: [\d-]+ [\d:]+/, `Last update: ${now}`)
    .trimEnd()
    .split(/\r?\n/);
  const rows = lines.filter((l) => isRow(l) && cells(l)[0] !== FIXED[0]).map(cells);
  // The chat gives a column no width, so the head itself is made as wide as the longest name below it, in both
  // tables alike. Without this the names wrap.
  const head = (name, column) => {
    if (!FIXED.includes(name)) return name;
    const longest = Math.max(0, ...rows.map((row) => width(row[column] ?? '')));
    return [...name, ...EMPTY.repeat(Math.max(0, Math.ceil(longest - width(name))))].join(JOIN);
  };
  const place = (row) => {
    const project = order.projects.findIndex((p) => p.name === row[0]);
    if (project < 0) throw new Error(`board.json has no project "${row[0]}"`);
    const tab = order.projects[project].tabs.indexOf(row[1]);
    if (tab < 0) throw new Error(`board.json has no tab "${row[1]}" under "${row[0]}"`);
    return project * 1000 + tab;
  };
  let columns = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i])) {
      saved.push(lines[i]);
      out.push(lines[i]);
      continue;
    }
    if (cells(lines[i])[0] === FIXED[0]) {
      columns = cells(lines[i]).length;
      saved.push(lines[i]);
      out.push(line(cells(lines[i]).map(head)));
      continue;
    }
    const table = [];
    for (; i < lines.length && isRow(lines[i]); i++) table.push(cells(lines[i]));
    i--;
    const broken = table.find((row) => row.length !== columns);
    if (broken)
      throw new Error(
        `this row needs ${columns} cells (a | inside a cell is \\|): ${line(broken)}`,
      );
    let before = [];
    // The place is taken before sorting: a single row is never compared, and its names are checked too.
    const placed = table.map((row) => [place(row), row]).sort((a, b) => a[0] - b[0]);
    for (const [, row] of placed) {
      saved.push(line(row));
      const [project, tab, ...rest] = row;
      const same = project === before[0];
      out.push(line([same ? '' : `**${project}**`, same && tab === before[1] ? '' : tab, ...rest]));
      before = row;
    }
  }
  const shown = out
    .filter((l) => !l.startsWith('<!--'))
    .join('\n')
    .trim();
  return { saved: `${saved.join('\n')}\n`, shown };
}

// Written beside the file and moved over it, so a write that fails leaves the old file whole.
function save(file, text) {
  const target = realpathSync(file); // a link stays a link
  const partial = `${target}.partial`;
  try {
    writeFileSync(partial, text);
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

function main() {
  const dir = process.env.CONTROL_TOWER_DIR || path.join(homedir(), 'Documents', 'control-tower');
  const file = path.join(dir, 'board.md');
  try {
    const order = JSON.parse(readFileSync(path.join(dir, 'board.json'), 'utf8'));
    const now = new Date().toLocaleString('sv-SE').slice(0, 16);
    const { saved, shown } = printBoard(readFileSync(file, 'utf8'), order, now);
    save(file, saved);
    console.log(shown);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

// Not `import.meta.main`, which Node has only from 24.2; the setup wizard accepts Node 22.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main();
