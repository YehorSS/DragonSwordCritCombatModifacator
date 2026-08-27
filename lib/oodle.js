// Oodle decompression, needed because every table in the game's paks is
// Kraken-compressed. The DLL is Epic's own redistributable (Oodle 2.9.10).
const koffi = require('koffi');
const path = require('path');

let fn = null;

function load() {
  if (fn) return fn;
  const dll = path.join(__dirname, '..', 'tools', 'oo2core_9_win64.dll');
  const lib = koffi.load(dll);
  fn = lib.func('int64 OodleLZ_Decompress(const void* comp, int64 compSize, void* raw, int64 rawSize,'
    + ' int fuzz, int crc, int verbose, void* dbb, int64 dbs, void* cb, void* cbu,'
    + ' void* mem, int64 memSize, int phase)');
  return fn;
}

function decompress(comp, rawSize) {
  const out = Buffer.allocUnsafe(rawSize);
  const n = Number(load()(comp, comp.length, out, rawSize, 1, 0, 0, null, 0, null, null, null, 0, 3));
  if (n !== rawSize) throw new Error(`Oodle вернул ${n}, ожидалось ${rawSize}`);
  return out;
}

module.exports = { decompress };
