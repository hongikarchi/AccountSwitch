// Writes a small compound file (MS-CFB, version 3) for the tests: `tree` is an object whose values
// are Buffers (streams) or objects (storages). Made-up mails only.
const FREE = 0xffffffff;
const END = 0xfffffffe;

export function compound(tree) {
  const entries = [{ name: 'Root Entry', kind: 5, data: null }];
  const add = (node) => {
    const ids = Object.entries(node).map(([name, v]) => {
      const id = entries.push({ name, kind: Buffer.isBuffer(v) ? 2 : 1, data: v }) - 1;
      return id;
    });
    for (const id of ids)
      if (entries[id].kind === 1) entries[id].child = add(entries[id].data);
    // Siblings as one chain to the right: valid to walk, though not balanced.
    const order = (a, b) => {
      const [x, y] = [entries[a].name, entries[b].name];
      return x.length - y.length || (x.toUpperCase() < y.toUpperCase() ? -1 : 1);
    };
    ids.sort(order);
    ids.forEach((id, i) => (entries[id].right = ids[i + 1] ?? FREE));
    return ids[0] ?? FREE;
  };
  entries[0].child = add(tree);

  const sectors = [];
  const fat = [];
  const put = (buf) => {
    if (!buf.length) return END;
    const first = sectors.length;
    const n = Math.ceil(buf.length / 512);
    for (let i = 0; i < n; i++) {
      const s = Buffer.alloc(512);
      buf.copy(s, 0, i * 512, (i + 1) * 512);
      sectors.push(s);
      fat.push(i + 1 < n ? first + i + 1 : END);
    }
    return first;
  };
  const u32 = (list) => {
    const b = Buffer.alloc(list.length * 4);
    list.forEach((n, i) => b.writeUInt32LE(n, i * 4));
    return b;
  };

  const mini = [];
  const miniFat = [];
  for (const e of entries) {
    if (e.kind !== 2) continue;
    if (e.data.length >= 4096) e.start = put(e.data);
    else if (!e.data.length) e.start = END;
    else {
      const n = Math.ceil(e.data.length / 64);
      e.start = miniFat.length;
      for (let i = 0; i < n; i++) miniFat.push(i + 1 < n ? e.start + i + 1 : END);
      mini.push(e.data, Buffer.alloc(n * 64 - e.data.length));
    }
  }
  const miniStream = Buffer.concat(mini);
  entries[0].start = put(miniStream);
  while (miniFat.length % 128) miniFat.push(FREE);
  const miniFatStart = put(u32(miniFat));

  const dir = Buffer.alloc(Math.ceil(entries.length / 4) * 512);
  entries.forEach((e, i) => {
    const at = i * 128;
    const name = Buffer.from(`${e.name}\0`, 'utf16le');
    name.copy(dir, at);
    dir.writeUInt16LE(name.length, at + 64);
    dir[at + 66] = e.kind;
    dir[at + 67] = 1;
    dir.writeUInt32LE(FREE, at + 68);
    dir.writeUInt32LE(e.right ?? FREE, at + 72);
    dir.writeUInt32LE(e.child ?? FREE, at + 76);
    dir.writeUInt32LE(e.kind === 1 ? 0 : e.start, at + 116);
    dir.writeUInt32LE(e.kind === 2 ? e.data.length : e.kind === 5 ? miniStream.length : 0, at + 120);
  });
  for (let i = entries.length; i % 4; i++)
    for (const o of [68, 72, 76]) dir.writeUInt32LE(FREE, i * 128 + o);
  const dirStart = put(dir);

  let fatCount = 1;
  while (fatCount * 128 < sectors.length + fatCount) fatCount++;
  const fatStart = sectors.length;
  for (let i = 0; i < fatCount; i++) fat.push(0xfffffffd);
  while (fat.length % 128) fat.push(FREE);
  const head = Buffer.alloc(512, 0xff);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head);
  head.fill(0, 8, 76);
  head.writeUInt16LE(0x3e, 24);
  head.writeUInt16LE(3, 26);
  head.writeUInt16LE(0xfffe, 28);
  head.writeUInt16LE(9, 30);
  head.writeUInt16LE(6, 32);
  head.writeUInt32LE(fatCount, 44);
  head.writeUInt32LE(dirStart, 48);
  head.writeUInt32LE(4096, 56);
  head.writeUInt32LE(miniFatStart, 60);
  head.writeUInt32LE(miniFat.length / 128, 64);
  head.writeUInt32LE(END, 68);
  for (let i = 0; i < fatCount; i++) head.writeUInt32LE(fatStart + i, 76 + i * 4);
  return Buffer.concat([head, ...sectors, u32(fat)]);
}

/** A properties stream: `skip` zero bytes, then [tag, 8 bytes of value] each. */
export function properties(skip, list) {
  return Buffer.concat([
    Buffer.alloc(skip),
    ...list.map(([tag, value]) => {
      const b = Buffer.alloc(16);
      b.writeUInt32LE(tag, 0);
      b.writeUInt32LE(6, 4);
      value.copy(b, 8);
      return b;
    }),
  ]);
}

export const wide = (text) => Buffer.from(text, 'utf16le');

export function fileTime(iso) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(Date.parse(iso) + 11644473600000) * 10000n);
  return b;
}

/** A made-up mail as Outlook saves it, with one attachment larger than a small stream. */
export function sampleMsg() {
  const long = (n) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(n);
    return b;
  };
  return compound({
    '__nameid_version1.0': {
      '__substg1.0_00020102': Buffer.alloc(0),
      '__substg1.0_00030102': Buffer.alloc(0),
      '__substg1.0_00040102': Buffer.alloc(0),
    },
    '__properties_version1.0': properties(32, [
      [0x00390040, fileTime('2026-12-01T05:30:00Z')],
      [0x3ffd0003, long(949)],
      [0x340d0003, long(0x40000)],
    ]),
    '__substg1.0_001A001F': wide('IPM.Note'),
    '__substg1.0_0037001F': wide('난간 높이 협의 회신'),
    '__substg1.0_0C1A001F': wide('견본 담당자'),
    '__substg1.0_5D01001F': wide('sample@example.invalid'),
    '__substg1.0_0E04001F': wide('견본 수신자'),
    '__substg1.0_1000001F': wide('난간은 1.2미터로 합니다.\r\n도면을 붙입니다.'),
    '__attach_version1.0_#00000000': {
      '__properties_version1.0': properties(8, [[0x37050003, long(1)]]),
      '__substg1.0_3707001F': wide('견본 도면.pdf'),
      '__substg1.0_37010102': Buffer.alloc(9000, 'pdf '),
    },
  });
}
