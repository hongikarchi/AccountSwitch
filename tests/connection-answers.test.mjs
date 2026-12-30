// `tests/helpers/engine/connection-answers.json` says what the Node engine takes from the texts that gh,
// wrangler, vercel and git print (SPEC 8.6, 8.7), and which settings of git it then writes.
// `src/engine/src/connections` is tested against the same table, so this shows that the table is true.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CloudflareLogin,
  VercelLogin,
  cloudflareUrl,
  readCloudflare,
  readVercel,
  vercelDevice,
} from '../src/core/connections/deploy-login.ts';
import { GitHubLogin, readStatus } from '../src/core/connections/github-login.ts';
import { incomplete, plan, readAccount, readValue } from '../src/core/connections/git-settings.ts';

const table = JSON.parse(
  readFileSync(new URL('./helpers/engine/connection-answers.json', import.meta.url), 'utf8'),
);

/** Each function for each row: without `says` there is nothing to take. */
const same = (rows, answer) => {
  for (const row of rows) assert.deepEqual(answer(row), row.says, JSON.stringify(row));
};
const output = (row) => row.output ?? JSON.stringify(row.json);

test('of the state, only the kind and an account name are kept', () => {
  for (const [service, read] of Object.entries({
    github: readStatus,
    cloudflare: readCloudflare,
    vercel: readVercel,
  }))
    same(table[service], (row) => read(row.code, output(row), row.errors ?? ''));
});

test('a sign-in address is taken only from the service itself', () => {
  same(table.cloudflareAddress, (row) => cloudflareUrl(row.seen));
  same(table.vercelCode, (row) => vercelDevice(row.seen)?.code);
  for (const { seen, says } of table.vercelCode.filter((row) => row.says))
    assert.equal(vercelDevice(seen).url, `https://vercel.com/oauth/device?user_code=${says}`);
});

test('of a sign-in, only its code or address, that it is saved and why it failed are taken', () => {
  const services = { github: GitHubLogin, cloudflare: CloudflareLogin, vercel: VercelLogin };
  for (const row of table.signIn) {
    const { login } = new services[row.service]().definition;
    const job = {};
    for (const seen of [row.seen, row.then ?? row.seen]) login.read(seen, job);
    const why = JSON.stringify(row);
    assert.deepEqual(JSON.parse(JSON.stringify(job)), row.shows, why);
    assert.equal(login.failure?.(row.seen), row.failure, why);
    assert.equal(login.doneText?.test(row.seen) ?? false, row.saved ?? false, why);
  }
});

test('git settings: only empty values are filled; long paths on Windows only', () => {
  same(table.gitAccount, (row) => readAccount(row.code, output(row)));
  same(table.gitSetting, (row) => readValue({ code: row.code, out: output(row), err: '' }));
  const octoCat = { id: 7, login: 'octo-cat', name: 'Octo Cat' };
  // A text is set, null is not, and with false git cannot read it.
  const setting = (value) =>
    value === false ? { kind: 'broken' } : value ? { kind: 'set', value } : { kind: 'unset' };
  for (const row of table.gitMissing) {
    const [name, email, longpaths] = row.settings.map(setting);
    const current = { name, email, longpaths };
    const account = row.account ? octoCat : undefined;
    const why = JSON.stringify(row);
    assert.deepEqual(plan(current, account, 'win32'), row.windows, why);
    assert.deepEqual(plan(current, account, 'darwin'), row.mac, why);
    const both = ['win32', 'darwin'].map((platform) => incomplete(current, platform));
    assert.deepEqual(both, row.incomplete, why);
  }
});
