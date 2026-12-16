// Reads a mail saved as .eml or .msg: who, when, the subject, the body as plain text, and its
// attachments, which go into a folder under safe names. Nothing is opened, run or fetched, and
// no link is followed. Node only, nothing to install.
//
//   node read-mail.mjs <mail file> [--out <folder for the attachments>]
//
// Prints one JSON object. Exit codes: 0 read; 1 not readable (the reason on stderr); 2 usage.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

class Unreadable extends Error {}

/* ---------- text ---------- */

/** Korean mail names its charset in many ways; an unknown one is read as UTF-8. */
function decode(bytes, charset) {
  const name = (charset ?? '').trim().toLowerCase();
  const alias = /^(ks_c_5601.*|cp949|ms949|uhc|x-windows-949|949)$/.test(name) ? 'euc-kr' : name;
  try {
    return new TextDecoder(alias || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const latin = (bytes) => Buffer.from(bytes).toString('latin1');

const quotedPrintable = (text) =>
  Buffer.from(
    text
      .replace(/[ \t]+(?=\r?\n|$)/g, '')
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
    'latin1',
  );

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text of an HTML body: no markup, no hidden parts, a link's address beside its words. */
export function htmlToText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<a\b[^>]*\bhref\s*=\s*["']?(https?:[^"'\s>]+)[^>]*>([\s\S]*?)<\/a>/gi, (_, url, words) =>
      words.replace(/<[^>]*>/g, '').trim() === url ? url : `${words} (${url})`,
    )
    .replace(/\s+/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, '\t')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, e) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .split('\n')
    .map((l) => l.replace(/^ +| +$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ---------- .eml (RFC 5322, MIME) ---------- */

/** `=?charset?B|Q?...?=` in a header; a letter may be split over neighbouring words. */
function words(value) {
  const joined = value.replace(/(\?=)\s+(?==\?)/g, '$1');
  return joined.replace(/(?:=\?[^?]+\?[bq]\?[^?]*\?=)+/gi, (run) => {
    let out = '';
    let bytes = [];
    let charset = null;
    const flush = () => {
      if (bytes.length) out += decode(Buffer.concat(bytes), charset);
      bytes = [];
    };
    for (const m of run.matchAll(/=\?([^?*]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi)) {
      if (charset !== null && charset.toLowerCase() !== m[1].toLowerCase()) flush();
      charset = m[1];
      bytes.push(
        m[2].toLowerCase() === 'b'
          ? Buffer.from(m[3], 'base64')
          : quotedPrintable(m[3].replace(/_/g, ' ')),
      );
    }
    flush();
    return out;
  });
}

function splitHead(text) {
  const at = /\r?\n\r?\n/.exec(text);
  const head = at ? text.slice(0, at.index) : text;
  const headers = new Map();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([^\s:]+)\s*:\s*(.*)$/.exec(line);
    if (m && !headers.has(m[1].toLowerCase())) headers.set(m[1].toLowerCase(), m[2]);
  }
  return { headers, body: at ? text.slice(at.index + at[0].length) : '' };
}

/** A header that is raw 8-bit text, as some Korean programs write it. */
function header(headers, name) {
  const raw = headers.get(name);
  if (raw === undefined) return '';
  if (!/[\x80-\xff]/.test(raw)) return words(raw).trim();
  const bytes = Buffer.from(raw, 'latin1');
  const utf8 = bytes.toString('utf8');
  return words(utf8.includes('\ufffd') ? decode(bytes, 'euc-kr') : utf8).trim();
}

/** `type/sub; name=value`, with RFC 2231's `name*=` and `name*0*=` forms. */
function params(value = '') {
  const [first = '', ...rest] = value.match(/(?:[^;"]|"(?:[^"\\]|\\.)*")+/g) ?? [];
  const out = {};
  const parts = {};
  for (const p of rest) {
    const m = /^\s*([^\s=*]+)(?:\*(\d+))?(\*)?\s*=\s*([\s\S]*)$/.exec(p);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const v = m[4].trim().replace(/^"([\s\S]*)"$/, '$1').replace(/\\(.)/g, '$1');
    if (m[2] === undefined && !m[3]) out[key] ??= words(v);
    else (parts[key] ??= []).push({ n: Number(m[2] ?? 0), coded: !!m[3], v });
  }
  for (const [key, list] of Object.entries(parts)) {
    list.sort((a, b) => a.n - b.n);
    const set = /^([^']*)'[^']*'/.exec(list[0].coded ? list[0].v : '');
    const bytes = list.map((p, i) => {
      const v = i === 0 && set ? p.v.slice(set[0].length) : p.v;
      return p.coded
        ? Buffer.from(v.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')
        : Buffer.from(v, 'latin1');
    });
    out[key] = decode(Buffer.concat(bytes), set?.[1]);
  }
  return { value: first.trim().toLowerCase(), params: out };
}

function parts(text, depth = 0) {
  if (depth > 20) throw new Unreadable('too many parts inside one another');
  const { headers, body } = splitHead(text);
  const type = params(headers.get('content-type') ?? 'text/plain');
  if (type.value.startsWith('multipart/') && type.params.boundary) {
    const mark = `--${type.params.boundary}`;
    const lines = body.split(/\r?\n/);
    const found = [];
    let open = null;
    for (const line of lines) {
      const l = line.trimEnd();
      if (l === mark || l === `${mark}--`) {
        if (open) found.push(open.join('\r\n'));
        open = l === mark ? [] : null;
        if (!open) break;
      } else open?.push(line);
    }
    if (open) found.push(open.join('\r\n'));
    return found.flatMap((p) => parts(p, depth + 1));
  }
  const coding = (headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  const bytes =
    coding === 'base64'
      ? Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
      : coding === 'quoted-printable'
        ? quotedPrintable(body)
        : Buffer.from(body, 'latin1');
  const where = params(headers.get('content-disposition'));
  const name = where.params.filename ?? type.params.name;
  return [{ type, where: where.value, name, bytes }];
}

function readEml(bytes) {
  const text = latin(bytes);
  const { headers } = splitHead(text);
  if (!['from', 'date', 'subject', 'received', 'message-id'].some((h) => headers.has(h)))
    throw new Unreadable('no mail headers in the file');
  const all = parts(text);
  const isBody = (p) => p.where !== 'attachment' && !p.name && /^text\/(plain|html)$/.test(p.type.value);
  const plain = all.filter((p) => isBody(p) && p.type.value === 'text/plain');
  const html = all.filter((p) => isBody(p) && p.type.value === 'text/html');
  const read = (p) => decode(p.bytes, p.type.params.charset);
  const body = plain.map(read).join('\n').trim() || html.map((p) => htmlToText(read(p))).join('\n');
  return {
    from: header(headers, 'from'),
    to: header(headers, 'to'),
    cc: header(headers, 'cc'),
    date: header(headers, 'date'),
    subject: header(headers, 'subject'),
    body: body.replace(/\r\n/g, '\n').trim(),
    attachments: all
      .filter((p) => !isBody(p))
      .map((p) => ({
        name: p.name || (p.type.value === 'message/rfc822' ? 'mail.eml' : 'attachment'),
        bytes: p.bytes,
      })),
  };
}

/* ---------- .msg (MS-CFB, MS-OXMSG) ---------- */

const CFB = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const END = 0xfffffffa; // every mark (free, end of chain, FAT, DIFAT) is at or above it

/** The compound file's tree: each storage a Map of its children, each stream a Buffer. */
function openCompound(b) {
  const size = 1 << b.readUInt16LE(30);
  const mini = 1 << b.readUInt16LE(32);
  const cutoff = b.readUInt32LE(56);
  if (size < 512 || size > 4096 || mini > size) throw new Unreadable('the file is damaged');
  const sector = (n) => b.subarray((n + 1) * size, (n + 2) * size);
  const most = Math.ceil(b.length / size);
  const chain = (start, table) => {
    const out = [];
    for (let n = start; n < END; n = table[n] ?? END) {
      if (out.length > most * (size / mini)) throw new Unreadable('the file is damaged');
      out.push(n);
    }
    return out;
  };
  const numbers = (buf) => Array.from({ length: buf.length >> 2 }, (_, i) => buf.readUInt32LE(i * 4));
  const fatSectors = numbers(b.subarray(76, 512)).filter((n) => n < END);
  for (let n = b.readUInt32LE(68), i = 0; n < END && i <= most; i++) {
    const list = numbers(sector(n));
    n = list.pop() ?? END;
    fatSectors.push(...list.filter((x) => x < END));
  }
  const fat = fatSectors.flatMap((n) => numbers(sector(n)));
  const join = (start) => Buffer.concat(chain(start, fat).map(sector));
  const directory = join(b.readUInt32LE(48));
  const miniFat = numbers(join(b.readUInt32LE(60)));
  const entry = (i) => {
    const e = directory.subarray(i * 128, (i + 1) * 128);
    if (e.length < 128) throw new Unreadable('the file is damaged');
    return {
      name: e.subarray(0, Math.max(0, e.readUInt16LE(64) - 2)).toString('utf16le'),
      kind: e[66],
      left: e.readUInt32LE(68),
      right: e.readUInt32LE(72),
      child: e.readUInt32LE(76),
      start: e.readUInt32LE(116),
      size: e.readUInt32LE(120),
    };
  };
  const root = entry(0);
  const small = join(root.start);
  const bytes = (e) =>
    (e.size < cutoff
      ? Buffer.concat(chain(e.start, miniFat).map((n) => small.subarray(n * mini, (n + 1) * mini)))
      : join(e.start)
    ).subarray(0, e.size);
  const seen = new Set();
  const children = (first) => {
    const out = new Map();
    const todo = [first];
    while (todo.length) {
      const i = todo.pop();
      if (i >= END) continue;
      if (seen.has(i)) throw new Unreadable('the file is damaged');
      seen.add(i);
      const e = entry(i);
      todo.push(e.left, e.right);
      out.set(e.name.toLowerCase(), e.kind === 1 ? children(e.child) : bytes(e));
    }
    return out;
  };
  return children(root.child);
}

/** A property's text: Unicode (001F), or in the code page the mail names (001E). */
function property(dir, id, page) {
  const wide = dir.get(`__substg1.0_${id}001f`);
  if (wide) return wide.toString('utf16le').replace(/\0+$/, '');
  const narrow = dir.get(`__substg1.0_${id}001e`);
  return narrow ? decode(narrow, page).replace(/\0+$/, '') : '';
}

/** A fixed-size property out of the properties stream, after its header of `skip` bytes. */
function fixed(dir, skip, tag) {
  const p = dir.get('__properties_version1.0');
  for (let at = skip; p && at + 16 <= p.length; at += 16)
    if (p.readUInt32LE(at) === tag) return p.subarray(at + 8, at + 16);
  return null;
}

const pageName = (n) => (n === 65001 ? 'utf-8' : n === 949 || n === 51949 ? 'euc-kr' : n ? `windows-${n}` : 'euc-kr');

function readMsg(file) {
  const dir = openCompound(file);
  if (!dir.has('__properties_version1.0')) throw new Unreadable('not a mail saved by Outlook');
  const page = pageName((fixed(dir, 32, 0x3ffd0003) ?? fixed(dir, 32, 0x3fde0003))?.readUInt32LE(0));
  const get = (id) => property(dir, id, page);
  const who = (name, address) => (address && address !== name ? `${name} <${address}>`.trim() : name);
  const time = fixed(dir, 32, 0x00390040) ?? fixed(dir, 32, 0x0e060040);
  const html = dir.get('__substg1.0_10130102');
  const htmlPage = pageName(fixed(dir, 32, 0x3fde0003)?.readUInt32LE(0));
  let body = get('1000').replace(/\r\n/g, '\n').trim();
  if (!body && html) body = htmlToText(decode(html, htmlPage));
  if (!body) body = htmlToText(get('1013'));
  const onlyRtf = !body && dir.has('__substg1.0_10090102');
  const attachments = [...dir]
    .filter(([name, v]) => name.startsWith('__attach_version1.0_') && v instanceof Map)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, a]) => ({
      name: property(a, '3707', page) || property(a, '3704', page) || property(a, '3001', page) || 'attachment',
      // A mail or an OLE object attached as a storage has no bytes of its own to save.
      bytes: a.get('__substg1.0_37010102') ?? null,
    }));
  return {
    from: who(get('0c1a'), get('5d01') || get('0c1f')),
    to: get('0e04'),
    cc: get('0e03'),
    date: time ? new Date(Number(time.readBigUInt64LE(0) / 10000n) - 11644473600000).toISOString() : '',
    subject: get('0037'),
    body,
    ...(onlyRtf ? { note: 'The body is kept only as Outlook rich text, which this script does not read.' } : {}),
    attachments,
  };
}

/* ---------- attachments ---------- */

/** A name that stays inside the folder on Windows and macOS, whatever the mail says. */
export function safeName(name, taken) {
  const base =
    path.posix
      .basename(name.replace(/\\/g, '/'))
      .normalize('NFC')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '_')
      .replace(/[. ]+$/, '')
      .slice(-120) || 'attachment';
  const free = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? `_${base}` : base;
  const { name: stem, ext } = path.parse(free);
  let out = free;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

export function readMail(file) {
  if (file.subarray(0, 8).equals(CFB)) {
    try {
      return readMsg(file);
    } catch (e) {
      if (e instanceof RangeError) throw new Unreadable('the file is damaged');
      throw e;
    }
  }
  return readEml(file);
}

function main(args) {
  const at = args.indexOf('--out');
  const out = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (args.length !== 1 || (at >= 0 && !out)) {
    process.stderr.write('usage: node read-mail.mjs <mail file> [--out <folder>]\n');
    return 2;
  }
  let mail;
  try {
    mail = readMail(readFileSync(args[0]));
  } catch (e) {
    if (!(e instanceof Unreadable) && !e.code) throw e;
    process.stderr.write(`read-mail: ${e.message}\n`);
    return 1;
  }
  if (out) mkdirSync(out, { recursive: true });
  const taken = new Set();
  const attachments = mail.attachments.map((a) => {
    if (!a.bytes) return { name: a.name, size: null, note: 'attached as an Outlook item: not saved' };
    const item = { name: a.name, size: a.bytes.length };
    if (!out) return item;
    const saved = path.resolve(out, safeName(a.name, taken));
    // Never over a file that is there.
    writeFileSync(saved, a.bytes, { flag: 'wx' });
    return { ...item, saved };
  });
  process.stdout.write(`${JSON.stringify({ ...mail, attachments }, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
