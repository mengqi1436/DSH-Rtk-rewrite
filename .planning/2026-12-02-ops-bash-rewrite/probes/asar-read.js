import fs from 'node:fs';

// 最小 asar 读取器：Chromium Pickle 头 8 字节 + 4 字节 headerStringSize + JSON
export function readAsarIndex(file) {
  const fd = fs.openSync(file, 'r');
  // 双层 Pickle（Electron asar/lib/disk.js）：
  //   文件头 8 字节 = pickle[payloadSize=4][headerPickleSize]
  //   headerBuf = 从 offset 8 读 headerPickleSize 字节，其自身 = pickle[payloadSize][jsonLen][json...]
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  const headerPickleSize = head.readUInt32LE(4);
  const headerBuf = Buffer.alloc(headerPickleSize);
  fs.readSync(fd, headerBuf, 0, headerPickleSize, 8);
  const jsonSize = headerBuf.readUInt32LE(4);
  const jsonBuf = headerBuf.subarray(8, 8 + jsonSize);
  const headerStringSize = headerPickleSize;
  const header = JSON.parse(jsonBuf.toString('utf8'));
  const dataStart = 8 + headerStringSize;
  const fileSize = fs.statSync(file).size;
  fs.closeSync(fd);
  return { header, dataStart, fileSize };
}

export function walk(node, prefix, out, filter) {
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const p = prefix === '' ? name : prefix + '/' + name;
    if (entry.files) walk(entry, p, out, filter);
    else if (!filter || filter(p)) out.push({ path: p, size: Number(entry.size), offset: Number(entry.offset) });
  }
  return out;
}

export function readMember(asar, rec, dataStart) {
  const fd = fs.openSync(asar, 'r');
  const buf = Buffer.alloc(rec.size);
  fs.readSync(fd, buf, 0, rec.size, dataStart + rec.offset);
  fs.closeSync(fd);
  return buf.toString('utf8');
}
