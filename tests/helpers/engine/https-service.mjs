// A service on this computer with a certificate that nobody knows, for the test of src/engine/src/
// https.rs. It says its address and then its certificate on standard output, answers each question
// with how many it got so far, and ends with its input.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Git for Windows brings one, which is not on the PATH of every shell.
const ofGit = join(process.env.ProgramFiles ?? '', 'Git', 'usr', 'bin', 'openssl.exe');
const openssl = existsSync(ofGit) ? ofGit : 'openssl';
const folder = mkdtempSync(join(tmpdir(), 'accountswitch-https-'));
const [key, cert] = ['key.pem', 'cert.pem'].map((name) => join(folder, name));
// What macOS asks of a server's certificate: its name, what it is for, and not too long a time.
const options = `req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost
  -addext subjectAltName=DNS:localhost -addext extendedKeyUsage=serverAuth`;
let own;
try {
  // Git's one takes what begins with a slash for a path, unless it is told not to.
  const env = { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' };
  const args = [...options.split(/\s+/), '-keyout', key, '-out', cert];
  execFileSync(openssl, args, { env, stdio: 'pipe' });
  own = { key: readFileSync(key), cert: readFileSync(cert) };
} finally {
  rmSync(folder, { recursive: true, force: true });
}

let questions = 0;
const server = createServer(own, (_request, response) => response.end(String(++questions)));
server.on('tlsClientError', () => {}); // The one that does not know the certificate.
server.listen(0, () => {
  console.log(`https://localhost:${server.address().port}`);
  console.log(own.cert.toString());
});
process.stdin.on('close', () => process.exit()).resume();
