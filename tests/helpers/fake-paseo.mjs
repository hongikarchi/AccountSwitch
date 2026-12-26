// A stand-in for Paseo's command line: writes down what it was asked and answers as an empty Paseo.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_PASEO_LOG, JSON.stringify(args) + '\n');
const answers = {
  status: '{"serverId":"srv_A"}',
  'workspace ls': '[]',
  'workspace create': '{"workspaceId":"w-1"}',
  ls: '[]',
};
process.stdout.write(answers[args.slice(0, 2).join(' ')] ?? answers[args[0]] ?? '');
