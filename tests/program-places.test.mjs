import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paseoCli } from '../src/core/system/paseo-cli.ts';
import { MAC_APP_FOLDERS, PASEO_FOLDERS } from '../src/core/system/program-places.ts';

test('the Windows shell looks for Paseo in the same folders, in the same order', () => {
  const form = readFileSync(
    new URL('../src/desktop/shell/ShellForm.cs', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  const show = form.slice(form.indexOf('private static void ShowPaseo()'));
  const [, list] = /foreach \(string folder in new\[\]\s*\{([\s\S]*?)\n\s*\}\)/.exec(show);
  assert.deepEqual(
    [...list.matchAll(/"([^"]*)"/g)].map(([, folder]) => folder),
    PASEO_FOLDERS,
  );
});

test("macOS: with Paseo in both applications folders, the wizard's comes first in the check and last for the CLI", () => {
  assert.deepEqual(MAC_APP_FOLDERS, ['%HOME%/Applications', '/Applications']);
  const cli = paseoCli({ platform: 'darwin', env: {}, home: '/Users/tester', exists: () => true });
  assert.equal(cli([]).program, '/Applications/Paseo.app/Contents/Resources/bin/paseo');
});
