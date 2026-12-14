// Stands in for `ego-browser nodejs` in tests/secret-store-ego-fill.test.mjs: reads the script on
// standard input, says what it got, and echoes it so the test can see the output is masked.
import { readFileSync } from 'node:fs';

const [mode] = process.argv.slice(2);
const script = readFileSync(0, 'utf8');
const expected = JSON.parse(process.env.FAKE_EGO_EXPECT ?? '{}');
process.stdout.write(
  `args:${process.argv.slice(2).join(',')}\n` +
    `has-id:${script.includes(JSON.stringify(expected.id))}\n` +
    `has-password:${script.includes(JSON.stringify(expected.password))}\n` +
    `placeholders-left:${/__ID__|__PASSWORD__/.test(script)}\n` +
    `check-host:${/const EGO_FILL_HOST = "([^"]*)"/.exec(script)?.[1] ?? ''}\n` +
    `echo:${script}\n`,
);
process.stderr.write(`stderr-echo:${script}\n`);
process.exit(mode === 'nodejs' ? 0 : 9);
