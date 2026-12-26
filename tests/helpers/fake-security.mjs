// A stand-in for macOS `/usr/bin/security`, for tests of the 키 store (SPEC 8.2). It keeps
// generic passwords in the JSON file named by FAKE_KEYCHAIN_FILE and answers only the two forms
// the store uses: `-i` with `add-generic-password -U -a <account> -s <service> -l <label> -w <hex>`
// on standard input, and `find-generic-password -a <account> -s <service> -w`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_KEYCHAIN_FILE;
const items = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const option = (args, flag) => args[args.indexOf(flag) + 1];
const args = process.argv.slice(2);

if (args[0] === '-i') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (part) => (input += part));
  process.stdin.on('end', () => {
    const words = input.trim().split(/\s+/);
    if (words[0] !== 'add-generic-password' || process.env.FAKE_KEYCHAIN_DENY) process.exit(1);
    items[`${option(words, '-s')}/${option(words, '-a')}`] = option(words, '-w');
    writeFileSync(file, JSON.stringify(items));
  });
} else if (args[0] === 'find-generic-password') {
  const value = items[`${option(args, '-s')}/${option(args, '-a')}`];
  if (value === undefined) process.exit(44);
  process.stdout.write(value + '\n');
} else process.exit(2);
