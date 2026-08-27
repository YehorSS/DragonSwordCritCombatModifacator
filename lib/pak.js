// Reader for DragonSword: Awakening .pak files.
//
// The layout is a stock Unreal Engine 5 pak (index V11), with two twists the
// engine's own tooling does not expect:
//   * the footer reports version 101 instead of 11, so repak and FModel bail
//     out before they get as far as the index;
//   * every region that comes back out of AES is XOR-ed a second time. Numeric
//     fields use 0x1D; each serialized string and byte-array uses its own byte
//     out of 0x18..0x1F. For strings that byte is recoverable - it is whatever
//     the NUL terminator decoded to - and for the encoded-entry blob there is
//     no terminator, so the eight candidates get tried and validated instead.
const fs = require('fs');
const crypto = require('crypto');

const XOR = 0x1d;
const MAGIC = 0x5a6f12e1;

function deobf(buf) { for (let i = 0; i < buf.length; i++) buf[i] ^= XOR; return buf; }

function decrypt(buf, key) {
  const d = crypto.createDecipheriv('aes-256-ecb', key, null);
  d.setAutoPadding(false);
  return deobf(Buffer.concat([d.update(buf), d.final()]));
}

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  u64() { const v = Number(this.b.readBigUInt64LE(this.o)); this.o += 8; return v; }
  i64() { const v = Number(this.b.readBigInt64LE(this.o)); this.o += 8; return v; }
  skip(n) { this.o += n; }
  str() {
    const n = this.i32();
    if (n === 0) return '';
    if (n < 0) { const s = this.b.slice(this.o, this.o - 2 * n - 2).toString('utf16le'); this.o += -2 * n; return s; }
    const extra = this.b[this.o + n - 1];
    const out = Buffer.allocUnsafe(n - 1);
    for (let i = 0; i < n - 1; i++) out[i] = this.b[this.o + i] ^ extra;
    this.o += n;
    return out.toString('latin1');
  }
}

function readFooter(path) {
  const size = fs.statSync(path).size;
  const fd = fs.openSync(path, 'r');
  const n = Math.min(size, 1024);
  const tail = Buffer.alloc(n);
  fs.readSync(fd, tail, 0, n, size - n);
  let at = -1;
  for (let i = n - 4; i >= 0; i--) if (tail.readUInt32LE(i) === MAGIC) { at = i; break; }
  if (at < 0) throw new Error('это не .pak файл: ' + path);
  const encryptedIndex = !!tail[at - 1];
  const r = new Reader(tail); r.o = at + 4;
  const version = r.u32();
  const indexOffset = r.u64();
  const indexSize = r.u64();
  r.skip(20);
  const methods = [];
  for (let i = 0; i < 5; i++) {
    const name = tail.slice(r.o, r.o + 32).toString('latin1').replace(/\0.*$/, '');
    r.o += 32;
    if (name) methods.push(name);
  }
  return { fd, size, version, encryptedIndex, indexOffset, indexSize, methods };
}

function readRegion(fd, off, len, key, encrypted) {
  const alignedLen = encrypted ? Math.ceil(len / 16) * 16 : len;
  const buf = Buffer.alloc(alignedLen);
  fs.readSync(fd, buf, 0, alignedLen, off);
  return encrypted ? decrypt(buf, key) : buf;
}

// FPakFile::DecodePakEntry - the compact bitfield form used by the index.
function decodeEntry(b, off) {
  const v = b.readUInt32LE(off); off += 4;
  const off32 = (v & 0x80000000) !== 0;
  const usize32 = (v & 0x40000000) !== 0;
  const size32 = (v & 0x20000000) !== 0;
  const method = (v >> 23) & 0x3f;
  const encrypted = (v & (1 << 22)) !== 0;
  const blockCount = (v >> 6) & 0xffff;
  // 0x3f in the low bits is the escape hatch meaning "block size follows".
  const bsBits = v & 0x3f;
  let blockSize = bsBits === 0x3f ? 0 : bsBits << 11;
  const rd = (is32) => {
    if (is32) { const x = b.readUInt32LE(off); off += 4; return x; }
    const x = Number(b.readBigUInt64LE(off)); off += 8; return x;
  };
  const offset = rd(off32);
  const uncompressed = rd(usize32);
  const size = method !== 0 ? rd(size32) : uncompressed;
  if (bsBits === 0x3f) { blockSize = b.readUInt32LE(off); off += 4; }
  const blocks = [];
  if (blockCount === 1 && !encrypted) {
    blocks.push({ start: 0, end: size });
  } else if (blockCount > 0) {
    let cur = 0;
    for (let i = 0; i < blockCount; i++) {
      const len = b.readUInt32LE(off); off += 4;
      blocks.push({ start: cur, end: cur + len });
      cur = Math.ceil((cur + len) / 16) * 16;
    }
  }
  return { offset, size, uncompressed, method, encrypted, blockSize, blocks, next: off };
}

// The inline FPakEntry header sitting immediately before each file's payload.
function readEntryHeader(fd, offset) {
  // Size the read to the block table: 44 header + 4 method + 4 count + 16/block + 5 tail.
  let need = 4096;
  {
    const probe = Buffer.alloc(52);
    fs.readSync(fd, probe, 0, 52, offset);
    if (probe.readUInt32LE(24) !== 0) need = 52 + 20 + 16 * probe.readInt32LE(48) + 16;
  }
  const b = Buffer.alloc(Math.max(need, 128));
  fs.readSync(fd, b, 0, b.length, offset);
  let o = 0;
  const i64 = () => { const v = Number(b.readBigInt64LE(o)); o += 8; return v; };
  const u32 = () => { const v = b.readUInt32LE(o); o += 4; return v; };
  i64();                                   // offset (always 0 in the inline copy)
  const size = i64();
  const uncompressed = i64();
  const method = u32();
  o += 20;                                 // hash
  const blocks = [];
  if (method !== 0) {
    const n = b.readInt32LE(o); o += 4;
    for (let i = 0; i < n; i++) { const s = i64(), e = i64(); blocks.push({ start: s, end: e }); }
  }
  const encrypted = !!b[o]; o += 1;
  const blockSize = u32();
  return { size, uncompressed, method, blocks, encrypted, blockSize, headerSize: o };
}

// The encoded-entry blob has no terminator to read its XOR byte off, so try all
// eight and keep the one where every entry in the pak decodes to something sane.
function unmaskEncoded(p) {
  for (let extra = 0; extra < 8; extra++) {
    const buf = Buffer.from(p.encoded);
    for (let i = 0; i < buf.length; i++) buf[i] ^= extra;
    let ok = true;
    for (const f of p.files) {
      try {
        const e = decodeEntry(buf, f.loc);
        if (e.method > 8 || e.offset < 0 || e.offset > p.size || e.uncompressed > (1 << 30)) { ok = false; break; }
      } catch { ok = false; break; }
    }
    if (ok) return buf;
  }
  throw new Error('не удалось разобрать таблицу файлов в паке');
}

function open(path, keyHex) {
  const key = Buffer.from(keyHex.replace(/^0x/i, ''), 'hex');
  const f = readFooter(path);
  const idx = readRegion(f.fd, f.indexOffset, f.indexSize, key, f.encryptedIndex);
  const r = new Reader(idx);
  const mount = r.str();
  const numEntries = r.i32();
  r.u64();                                          // path hash seed
  if (r.i32()) { r.i64(); r.i64(); r.skip(20); }    // path hash index
  let dirOff = 0, dirSize = 0;
  if (r.i32()) { dirOff = r.i64(); dirSize = r.i64(); r.skip(20); }
  const encodedSize = r.i32();
  const encoded = idx.slice(r.o, r.o + encodedSize);

  const dir = readRegion(f.fd, dirOff, dirSize, key, f.encryptedIndex);
  const dr = new Reader(dir);
  const files = [];
  const dirCount = dr.i32();
  for (let i = 0; i < dirCount; i++) {
    const dname = dr.str();
    const fcount = dr.i32();
    for (let j = 0; j < fcount; j++) {
      const fname = dr.str();
      files.push({ path: mount + dname.replace(/^\//, '') + fname, loc: dr.i32() });
    }
  }
  const p = { ...f, key, mount, numEntries, encoded, files };
  p.entries = unmaskEncoded(p);
  return p;
}

function readFile(p, file) {
  const oodle = require('./oodle.js');
  const e = decodeEntry(p.entries, file.loc);
  const h = readEntryHeader(p.fd, e.offset);
  if (h.method === 0) {
    return readRegion(p.fd, e.offset + h.headerSize, h.size, p.key, h.encrypted).slice(0, h.uncompressed);
  }
  const parts = [];
  let left = h.uncompressed;
  for (const b of h.blocks) {
    const len = b.end - b.start;
    const comp = readRegion(p.fd, e.offset + b.start, len, p.key, h.encrypted);
    const want = Math.min(h.blockSize, left);
    parts.push(oodle.decompress(comp.slice(0, len), want));
    left -= want;
  }
  return Buffer.concat(parts).slice(0, h.uncompressed);
}

function close(p) { try { fs.closeSync(p.fd); } catch { /* already gone */ } }

module.exports = { open, readFile, close, decodeEntry, readEntryHeader, readRegion, decrypt, deobf, Reader };
