import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  signIn,
  standInForProviders,
  startReceiver,
  useScratchHome,
} from '../tests/usage-report-helpers.mjs';

// 사용량 보내기 (SPEC 2.7) by hand: `npm run build:web`, then `node scripts/dev-usage-report.mjs`.
// It opens nothing and touches nothing of the installed app: a home of its own that is deleted at
// the end, invented accounts, and a receiving server on this computer. Enter gives a new code,
// "cut" cuts the computer off, "300" and the like answers every call so, "ok" ends that. The app
// meets it at its next turn, within about six minutes.

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-try-')));
const home = useScratchHome(root);
const directory = join(root, 'data');
mkdirSync(directory);
standInForProviders({ first: [42, 61], second: [100, 88], third: [7, 23] });
signIn(home, 'claude-cli', 'first', undefined, {
  refreshTokenExpiresAt: Date.now() + 12 * 86400_000,
});
signIn(home, 'codex-cli', 'third');

const { platform } = process;
process.env.FAKE_KEYCHAIN_FILE = join(root, 'keychain.json');
// Logins in files, never in the macOS keychain, as when the app is made on Windows.
Object.defineProperty(process, 'platform', { value: 'win32' });
const { startServer } = await import('../src/server/server.ts');
const { AccountProfiles } = await import('../src/core/accounts/account-profiles.ts');
const profiles = new AccountProfiles(join(directory, 'profiles'), () => false);
profiles.rename('claude-cli', 'default', '회사 계정');
profiles.rename('codex-cli', 'default', 'third@example.com');
const second = profiles.add('claude-cli', '개인 계정');
signIn(home, 'claude-cli', 'second', join(directory, 'profiles', second.id));
const receiver = await startReceiver();
const app = await startServer({
  directory,
  port: Number(process.env.ACCOUNTSWITCH_PORT) || 0,
  usageReport: { localHttp: true },
  ...(platform === 'win32'
    ? {}
    : { secretStore: { platform: 'darwin', security: resolve('tests/fake-security.mjs') } }),
});

console.log(`앱 화면: ${app.launchUrl}`);
console.log(`주소: ${receiver.address}`);
console.log(`코드: ${receiver.code()}`);
let shown = '';
const timer = setInterval(() => {
  const now = JSON.stringify([...receiver.states.values()], null, 2);
  if (now !== shown) console.log(`받은 내용: ${now}`);
  shown = now;
}, 500);

let codes = 0;
process.stdin.setEncoding('utf8').on('data', (text) => {
  const line = text.trim();
  if (line === 'cut') receiver.states.clear();
  else if (line === 'ok') receiver.answer = undefined;
  else if (/^\d{3}$/.test(line))
    receiver.answer = [Number(line), undefined, { Location: 'https://example.com/' }];
  else console.log(`코드: ${receiver.code(`TEST-${String(++codes).padStart(4, '0')}`)}`);
});
process.on('SIGINT', async () => {
  clearInterval(timer);
  await app.close();
  await receiver.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exit(0);
});
