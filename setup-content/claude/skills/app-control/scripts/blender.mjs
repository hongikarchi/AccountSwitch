#!/usr/bin/env node
// One UTF-8 JSON request on the installed Blender add-on's loopback socket.
// It keeps connections open and sends no delimiter. Stop after one complete JSON object.
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';

function request(verb, args) {
  if (verb === 'ping') return { type: 'ping' };
  if (verb === 'info') return { type: 'get_scene_info' };
  if (verb === 'run') {
    const code = args[0] === '-c' ? args[1] : args[0] && readFileSync(args[0], 'utf8');
    if (code) return { type: 'execute_code', params: { code } };
  }
  throw new Error('usage: blender.mjs ping | info | run <file.py> | run -c <code>');
}

async function send(command) {
  const socket = createConnection({ host: '127.0.0.1', port: 9876 });
  socket.setTimeout(command.type === 'ping' ? 10000 : 60000, () =>
    socket.destroy(new Error('Timed out. Check Blender before retrying.')),
  );
  try {
    socket.setEncoding('utf8');
    socket.write(JSON.stringify(command));
    let buffer = '';
    for await (const chunk of socket) {
      buffer += chunk;
      if (!buffer.trimEnd().endsWith('}')) continue;
      let reply;
      try {
        reply = JSON.parse(buffer);
      } catch {
        continue;
      }
      if (reply.status !== 'success') throw new Error(reply.message || 'Invalid Blender reply');
      if (command.type === 'ping' && !reply.result?.pong) throw new Error('Missing pong');
      return reply.result;
    }
    throw new Error('Blender closed the connection without a complete reply');
  } finally {
    socket.destroy();
  }
}

try {
  const result = await send(request(process.argv[2], process.argv.slice(3)));
  console.log(JSON.stringify({ ok: true, result }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 1;
}
