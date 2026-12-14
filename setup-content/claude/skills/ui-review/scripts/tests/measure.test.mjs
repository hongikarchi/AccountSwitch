// Runs measure.js on a made-up page of samples in the Chrome or Edge of this PC, without a window.
//   node --test "<skill dir>/scripts/tests/measure.test.mjs"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const here = import.meta.dirname;
const measure = readFileSync(join(here, '..', 'measure.js'), 'utf8');
const page = readFileSync(join(here, 'fixtures', 'samples.html'), 'utf8');
const browser = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);

/** What measure.js returns on the page, and the page's HTML before and after it ran. */
function run(options, html = page) {
  const folder = mkdtempSync(join(tmpdir(), 'ui-review-'));
  try {
    const call = `<script>
      const before = document.documentElement.outerHTML;
      const result = (${measure})(${JSON.stringify(options)});
      const same = before === document.documentElement.outerHTML;
      document.title = encodeURIComponent(JSON.stringify({ result, same }));
    </script></body>`;
    const file = join(folder, 'page.html');
    writeFileSync(file, html.replace('</body>', () => call));
    const flags = ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1280,900'];
    const args = [...flags, `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href];
    const out = spawnSync(browser, args, { encoding: 'utf8', timeout: 60000 });
    const title = /<title>([^<]*)<\/title>/.exec(out.stdout)?.[1] ?? '';
    assert.match(title, /^%7B/, `the script did not finish: ${out.stderr.slice(0, 600)}`);
    return JSON.parse(decodeURIComponent(title));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('only the real faults are found on a page of samples', { skip: !browser }, () => {
  const { result, same } = run({ skip: '[data-shown]' });
  assert.ok(same, 'the page is as it was');
  // The same fault in two cards is one entry with two places; so is a field's hint.
  assert.deepEqual(
    result.contrast.map((one) => [one.ratio, one.needed, one.count, /#([\w-]+)/.exec(one.places[0].at)[1]]),
    [
      [2.84, 4.5, 2, 'real-hint'],
      [2.76, 4.5, 1, 'real-soft'], // #222 at 45 % on white is about #9c9c9c
      [2.32, 4.5, 1, 'real-grow'],
    ],
  );
  assert.deepEqual(result.covered.map((one) => [one.at, one.by]), [['p#real-covered', 'div.stack > div.over']]);
  assert.deepEqual(
    result.shifts.map((one) => [one.state, one.places[0].at, one.by]).sort(),
    [
      ['focus', 'input#real-grow', 26],
      ['hover', 'button#real-bold.steady', 6],
    ],
  );
  assert.deepEqual(result.by_eye, []);
});

test('without `skip` what is shown on purpose is counted too', { skip: !browser }, () => {
  const { result } = run({});
  assert.equal(result.contrast.length, 4);
  assert.equal(result.by_eye.length, 1);
});
