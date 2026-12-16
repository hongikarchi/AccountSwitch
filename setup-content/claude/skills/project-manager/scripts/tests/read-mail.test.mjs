import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { htmlToText, readMail, safeName } from '../read-mail.mjs';
import { compound, properties, sampleMsg } from './compound.mjs';

const eml = (...lines) => Buffer.from(lines.join('\r\n'), 'utf8');
const b64 = (text) => Buffer.from(text).toString('base64');

test('an .eml with a Korean subject, two bodies and an attachment', () => {
  const m = readMail(
    eml(
      `From: =?UTF-8?B?${b64('견본 담당자')}?= <sample@example.invalid>`,
      'To: me@example.invalid',
      'Date: Tue, 1 Dec 2026 14:30:00 +0900',
      // One Korean letter cut over two encoded words, as long subjects are.
      `Subject: =?UTF-8?B?${Buffer.from('난간 높이').subarray(0, 4).toString('base64')}?=`,
      ` =?UTF-8?B?${Buffer.from('난간 높이').subarray(4).toString('base64')}?=`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="OUT"',
      '',
      'preamble',
      '--OUT',
      'Content-Type: multipart/alternative; boundary=IN',
      '',
      '--IN',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64('난간은 1.2미터로 합니다.'),
      '--IN',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>html</p>',
      '--IN--',
      '--OUT',
      'Content-Type: application/pdf',
      "Content-Disposition: attachment; filename*0*=UTF-8''%EA%B2%AC%EB%B3%B8; filename*1*=%20%EB%8F%84%EB%A9%B4.pdf",
      'Content-Transfer-Encoding: base64',
      '',
      b64('%PDF-sample'),
      '--OUT--',
      'epilogue',
    ),
  );
  assert.equal(m.subject, '난간 높이');
  assert.equal(m.from, '견본 담당자 <sample@example.invalid>');
  assert.equal(m.body, '난간은 1.2미터로 합니다.');
  assert.deepEqual(m.attachments.map((a) => [a.name, a.bytes.toString()]), [['견본 도면.pdf', '%PDF-sample']]);
});

test('an .eml in EUC-KR, named ks_c_5601-1987, quoted-printable, HTML only', () => {
  // "안녕" in EUC-KR.
  const m = readMail(
    eml(
      'From: a@example.invalid',
      'Subject: =?ks_c_5601-1987?Q?=BE=C8=B3=E7?=',
      'Content-Type: text/html; charset="ks_c_5601-1987"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<style>p{}</style><p>=BE=C8=B3=E7</p><p>a =',
      'b</p><script>alert(1)</script>',
    ),
  );
  assert.equal(m.subject, '안녕');
  assert.equal(m.body, '안녕\na b');
});

test('a .msg made the way Outlook saves one', () => {
  const m = readMail(sampleMsg());
  assert.equal(m.subject, '난간 높이 협의 회신');
  assert.equal(m.from, '견본 담당자 <sample@example.invalid>');
  assert.equal(m.to, '견본 수신자');
  assert.equal(m.date, '2026-12-01T05:30:00.000Z');
  assert.equal(m.body, '난간은 1.2미터로 합니다.\n도면을 붙입니다.');
  assert.equal(m.attachments[0].name, '견본 도면.pdf');
  assert.equal(m.attachments[0].bytes.length, 9000);
});

test('a .msg with code page text, and one whose body is rich text only', () => {
  const m = readMail(
    compound({
      '__properties_version1.0': properties(32, []),
      '__substg1.0_0037001E': Buffer.from([0xbe, 0xc8, 0xb3, 0xe7]),
      '__substg1.0_10090102': Buffer.from('rtf'),
    }),
  );
  assert.equal(m.subject, '안녕');
  assert.equal(m.body, '');
  assert.match(m.note, /rich text/);
});

test('damaged or other files are refused, never guessed at', () => {
  const whole = sampleMsg();
  for (const bad of [
    Buffer.from('not a mail'),
    Buffer.alloc(0),
    whole.subarray(0, 700),
    whole.subarray(0, whole.length >> 1),
    compound({ WordDocument: Buffer.from('x') }),
  ])
    assert.throws(() => {
      const m = readMail(bad);
      assert.notEqual(m.subject, undefined);
    });
});

test('a link shows where it goes; hidden markup does not come through', () => {
  assert.equal(
    htmlToText('<p>see <a href="https://evil.example/x">our bank</a> &amp; &#xAC00;<!-- hidden --></p>'),
    'see our bank (https://evil.example/x) & 가',
  );
});

test('an attachment name cannot leave the folder', () => {
  const taken = new Set();
  assert.equal(safeName('..\\..\\windows\\a.exe', taken), 'a.exe');
  assert.equal(safeName('/etc/A.exe', taken), 'A (2).exe');
  assert.equal(safeName('con.txt', taken), '_con.txt');
  assert.equal(safeName('..', taken), 'attachment');
  assert.equal(safeName('a:b?.pdf', taken), 'a_b_.pdf');
});

test('from the command line: attachments are saved, a bad file ends with 1', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'read-mail-'));
  const script = fileURLToPath(new URL('../read-mail.mjs', import.meta.url));
  try {
    const file = path.join(dir, '견본.msg');
    writeFileSync(file, sampleMsg());
    const run = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: 'utf8' });
    const ok = run(file, '--out', path.join(dir, 'out'));
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(readdirSync(path.join(dir, 'out')), ['견본 도면.pdf']);
    assert.equal(readFileSync(JSON.parse(ok.stdout).attachments[0].saved).length, 9000);
    writeFileSync(path.join(dir, 'x.eml'), 'hello');
    assert.equal(run(path.join(dir, 'x.eml')).status, 1);
    assert.equal(run().status, 2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
