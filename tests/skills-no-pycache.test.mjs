import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';

const skills = join(import.meta.dirname, '..', 'setup-content', 'claude', 'skills');
const OFF = /^\s*sys\.dont_write_bytecode = True\b/;

function filesOf(skill) {
  return readdirSync(join(skills, skill), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(py|md)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => [path, readFileSync(path, 'utf8')]);
}

/** What would leave a cache in one skill, given its files as `[path, text]`. */
function problems(files) {
  const python = files.filter(([path]) => path.endsWith('.py'));
  const own = new Set(python.map(([path]) => basename(path, '.py')));
  const importsOwn = (line) => own.has(/^\s*(?:import|from)\s+(\w+)/.exec(line)?.[1]);
  const isOff = (line) => OFF.test(line);
  const out = [];
  for (const [path, text] of python) {
    // A module that is only imported takes the setting of the script that imports it.
    const isTest = basename(path).startsWith('test_');
    if (!isTest && !/^if __name__ == ["']__main__["']/m.test(text)) continue;
    // Where a docstring shows an import, its line is not code.
    const code = text
      .replace(/("""|''')[\s\S]*?\1/g, (doc) => doc.replace(/[^\n]/g, ''))
      .split('\n');
    const first = code.findIndex(importsOwn);
    if (first < 0) continue;
    const conftest = python.find(
      ([other]) => dirname(other) === dirname(path) && basename(other) === 'conftest.py',
    );
    if (isTest && conftest?.[1].split('\n').some(isOff)) continue;
    const line = code.findIndex(isOff);
    if (line < 0 || line > first)
      out.push(`${path}: no sys.dont_write_bytecode before line ${first + 1}`);
  }
  // pytest caches a test file before the file's own first line runs, so its command needs the flags.
  for (const [path, text] of files)
    for (const [command] of text.matchAll(/--with pytest\b[\s\S]{0,200}?-m pytest[\s\S]{0,80}/g))
      if (!/ -B /.test(command) || !command.includes('-p no:cacheprovider'))
        out.push(`${path}: the pytest command lacks -B or -p no:cacheprovider`);
  return out;
}

test('a run of a common skill leaves no __pycache__ in its folder (#226)', () => {
  let checked = 0;
  for (const skill of readdirSync(skills)) {
    const files = filesOf(skill);
    checked += files.filter(([path]) => path.endsWith('.py')).length;
    assert.deepEqual(problems(files), [], skill);
  }
  assert.ok(checked > 50, `only ${checked} Python files were found`);
});

test('the check finds a script, a lazy import and a command that would leave one', () => {
  const main = '\nif __name__ == "__main__":\n    pass\n';
  const off = 'import sys\nsys.dont_write_bytecode = True\n';
  const found = (path, text) =>
    problems([
      ['s/helper.py', 'x = 1\n'],
      [path, text],
    ]).length;
  assert.equal(found('s/a.py', `import helper${main}`), 1);
  assert.equal(found('s/a.py', `def f():\n    from helper import x${main}`), 1);
  assert.equal(found('s/a.py', `import helper\n${off}${main}`), 1);
  assert.equal(found('s/a.py', `${off}import helper${main}`), 0);
  assert.equal(found('s/a.py', `import json${main}`), 0);
  assert.equal(found('s/test_a.py', 'import helper\n'), 1);
  const pytest = (flags) => `uv run --with pytest python ${flags} "x"`;
  assert.equal(found('s/SKILL.md', pytest('-X utf8 -m pytest -q')), 1);
  assert.equal(found('s/SKILL.md', pytest('-B -m pytest -p no:cacheprovider')), 0);
});
