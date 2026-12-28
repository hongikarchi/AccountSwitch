// A stand-in for macOS `/usr/bin/security`. It keeps generic passwords in the JSON file named by
// FAKE_KEYCHAIN_FILE and answers only the forms that the app uses:
// - the 키 store (SPEC 8.2): `-i` with `add-generic-password -U -a <account> -s <service> -l <label>
//   -w <hex>` on standard input;
// - the logins (SPEC 2.2): `add-generic-password -U -a <account> -s <service> -X <hex>` and
//   `delete-generic-password -a <account> -s <service>`;
// - both: `find-generic-password -a <account> -s <service> -w`.
// The file FAKE_KEYCHAIN_FAULT can say how calls on one item go wrong: { "service", "fails" }, where
// `fails` is 'after' (the next change is made and reported as failed), 'changes' (none is made) or
// 'all' (after a failed change nothing can be read either). It then counts them in `failed`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const { FAKE_KEYCHAIN_FILE: file, FAKE_KEYCHAIN_FAULT: planned } = process.env;
const read = (from) => (from && existsSync(from) ? JSON.parse(readFileSync(from, 'utf8')) : {});
const items = read(file);
const fault = read(planned);
const option = (args, flag) => args[args.indexOf(flag) + 1];
const name = (args) => `${option(args, '-s')}/${option(args, '-a')}`;

/** Whether this call goes wrong, as FAKE_KEYCHAIN_FAULT says; ends the program unless `act` is done. */
function call(args, isChange, act) {
  const { fails, service, failed = 0 } = fault;
  const isWrong =
    service === option(args, '-s') && fails && (isChange || (fails === 'all' && failed));
  if (!isWrong) return act();
  if (fails === 'after') act();
  const next = { ...fault, failed: failed + 1, ...(fails === 'after' ? { fails: undefined } : {}) };
  writeFileSync(planned, JSON.stringify(next));
  process.exit(1);
}
const change = (args, act) =>
  call(args, true, () => {
    act();
    writeFileSync(file, JSON.stringify(items));
  });

const args = process.argv.slice(2);
if (args[0] === '-i') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (part) => (input += part));
  process.stdin.on('end', () => {
    const words = input.trim().split(/\s+/);
    if (words[0] !== 'add-generic-password' || process.env.FAKE_KEYCHAIN_DENY) process.exit(1);
    items[name(words)] = option(words, '-w');
    writeFileSync(file, JSON.stringify(items));
  });
} else if (args[0] === 'add-generic-password' && args[1] === '-U') {
  const value = Buffer.from(option(args, '-X'), 'hex').toString('utf8');
  change(args, () => (items[name(args)] = value));
} else if (args[0] === 'delete-generic-password') {
  if (!(name(args) in items)) process.exit(44);
  change(args, () => delete items[name(args)]);
} else if (args[0] === 'find-generic-password') {
  const value = call(args, false, () => items[name(args)]);
  if (value === undefined) process.exit(44);
  process.stdout.write(value + '\n');
} else process.exit(2);
