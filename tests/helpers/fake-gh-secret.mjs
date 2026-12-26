// Stands in for `gh secret set` in tests/secret-store-deploy.test.mjs. It never talks to GitHub:
// it appends what it got (arguments, standard input) to FAKE_GH_SECRET_LOG as one JSON line, and
// echoes its input on both outputs on purpose, so the test can see the caller masks it.
import { appendFileSync, readFileSync } from 'node:fs';

const input = readFileSync(0, 'utf8');
appendFileSync(
  process.env.FAKE_GH_SECRET_LOG,
  JSON.stringify({ args: process.argv.slice(2), input }) + '\n',
);
process.stdout.write(`got:${input}\n`);
process.stderr.write(`✓ Set Actions secret (echo ${input})\n`);
process.exit(Number(process.env.FAKE_GH_SECRET_EXIT ?? 0));
