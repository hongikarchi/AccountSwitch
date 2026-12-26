// A stand-in for Paseo's command line: writes down what it was asked, and in which environment, and
// answers as an empty Paseo, or with the texts that the file FAKE_PASEO_ANSWERS holds by command.
// Of a list, each call takes the next one and the last one stays. With null it hangs.
import { appendFileSync, readFileSync } from 'node:fs';

const { FAKE_PASEO_LOG: log, FAKE_PASEO_ANSWERS: file } = process.env;
const args = process.argv.slice(2);
appendFileSync(log, JSON.stringify({ args, env: process.env, pid: process.pid }) + '\n');
const answers = {
  status: '{"serverId":"srv_A"}',
  'workspace ls': '[]',
  'workspace create': '{"workspaceId":"w-1"}',
  ls: '[]',
  ...(file && JSON.parse(readFileSync(file, 'utf8'))),
};
const command = [args.slice(0, 2).join(' '), args[0]].find((it) => it in answers);
const answer = [answers[command] ?? ''].flat();
const calls = readFileSync(log, 'utf8')
  .split('\n')
  .filter((line) => line && JSON.parse(line).args[0] === args[0]).length;
if (command && answers[command] === null) setTimeout(() => {}, 60_000);
else process.stdout.write(answer[Math.min(calls, answer.length) - 1]);
