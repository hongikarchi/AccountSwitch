// Stands in for `ego-browser nodejs` in tests/secret-store-deploy.test.mjs: reads the script on
// standard input and, as egoSave would on a page, prints FAKE_EGO_VALUE under the script's mark
// FAKE_EGO_TIMES times (default once). It also prints the value plainly and on standard error, so
// the test can see that the caller masks it.
import { readFileSync } from 'node:fs';

const script = readFileSync(0, 'utf8');
const mark = JSON.parse(/const EGO_SAVE_MARK = ("[^"]*");/.exec(script)?.[1] ?? '""');
const host = JSON.parse(/const EGO_SAVE_HOST = ("[^"]*");/.exec(script)?.[1] ?? '""');
const value = process.env.FAKE_EGO_VALUE ?? '';
const times = Number(process.env.FAKE_EGO_TIMES ?? 1);
process.stdout.write(`host:${host}\n`);
// FAKE_EGO_STDERR=1: the mark on standard error, as ego lite 0.6 prints console.log there.
const markOut = process.env.FAKE_EGO_STDERR ? process.stderr : process.stdout;
for (let i = 0; i < times; i++) markOut.write(mark + JSON.stringify(value) + '\n');
// The page's value reaches the output only after egoSave found it.
if (times) {
  process.stdout.write(`page says ${value}\n`);
  process.stderr.write(`stderr ${value}\n`);
}
process.exit(Number(process.env.FAKE_EGO_EXIT ?? 0));
