import { once } from 'node:events';
import http from 'node:http';

/** The highest port that browsers and `fetch` refuse: https://fetch.spec.whatwg.org/#port-blocking */
const LAST_BLOCKED_PORT = 10080;

/** A server on a free port of this computer that `fetch` opens. */
export async function listen(handler) {
  const server = http.createServer(handler);
  await once(server.listen(0, '127.0.0.1'), 'listening');
  if (server.address().port > LAST_BLOCKED_PORT) return server;
  // Held until there is another, so that the system cannot give it again.
  try {
    return await listen(handler);
  } finally {
    server.close();
  }
}
