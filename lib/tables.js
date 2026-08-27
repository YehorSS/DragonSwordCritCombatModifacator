// Editing the game's data files without disturbing them.
//
// Both formats here are machine-generated and byte-for-byte reproducible only
// if we leave them alone, so nothing is ever re-serialized: the original text
// is kept and only the specific numbers a slider moved get spliced in place.
// Every byte outside those numbers is the game's own.

// --- .table (UTF-8 BOM, CRLF, 2-space JSON) ---------------------------------

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le').slice(1), enc: 'utf16le' };
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.slice(3).toString('utf8'), enc: 'utf8bom' };
  return { text: buf.toString('utf8'), enc: 'utf8' };
}

function encode(text, enc) {
  if (enc === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (enc === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  return Buffer.from(text, 'utf8');
}

// Walk the top-level rows under "Data" and record where each one's body sits,
// so a field edit can be confined to the row it belongs to.
function rowSpans(text) {
  const spans = new Map();
  const at = text.indexOf('"Data"');
  if (at < 0) return spans;
  let i = text.indexOf('{', at);
  if (i < 0) return spans;
  i++;
  for (;;) {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
    if (i >= text.length || text[i] === '}') break;
    if (text[i] !== '"') break;
    const keyEnd = text.indexOf('"', i + 1);
    const key = text.slice(i + 1, keyEnd);
    let j = text.indexOf('{', keyEnd);
    if (j < 0) break;
    const start = j;
    let depth = 0, inStr = false;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) { j++; break; } }
    }
    spans.set(key, [start, j]);
    i = j;
  }
  return spans;
}

// Keep the shape of the number the game wrote: "0.000000" stays six decimals,
// "70" stays an integer. Drifting on that would rewrite untouched-looking rows.
function reformat(original, value) {
  const dot = original.indexOf('.');
  if (dot < 0) return String(Math.round(value));
  // Widen fractions a little so a x1.5 on "3.7" does not land back on "5.6";
  // untouched numbers keep their original token either way.
  const places = Math.min(Math.max(original.length - dot - 1, 3), 6);
  return value.toFixed(places);
}

const NUM = '-?\\d+(?:\\.\\d+)?(?:[eE][-+]?\\d+)?';

// Rewrite one field inside one region of the text. Returns [text, hits].
function patchJsonField(text, from, to, field, apply) {
  const re = new RegExp(`("${field}"\\s*:\\s*)(${NUM})`, 'g');
  const region = text.slice(from, to);
  let hits = 0;
  const patched = region.replace(re, (m, head, num) => {
    const next = apply(Number(num));
    if (next === null) return m;
    const token = reformat(num, next);
    if (token === num) return m;
    hits++;
    return head + token;
  });
  return [text.slice(0, from) + patched + text.slice(to), hits];
}

// --- .xml (flat elements, ns-prefixed attributes) ---------------------------

// Rewrite one attribute on every element the picker accepts.
function patchXmlAttr(text, field, apply, picker) {
  const el = /<ns\d+:[A-Za-z0-9_]+\s[^>]*\/>/g;
  let hits = 0;
  const out = text.replace(el, (tag) => {
    if (picker && !picker(xmlAttrs(tag))) return tag;
    const re = new RegExp(`(ns\\d+:${field}=")(${NUM})(")`);
    return tag.replace(re, (m, head, num, tail) => {
      const next = apply(Number(num));
      if (next === null) return m;
      const token = reformat(num, next);
      if (token === num) return m;
      hits++;
      return head + token + tail;
    });
  });
  return [out, hits];
}

function xmlAttrs(tag) {
  const out = {};
  const re = /ns\d+:([A-Za-z0-9_]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = m[2];
  return out;
}

module.exports = { decode, encode, rowSpans, patchJsonField, patchXmlAttr, xmlAttrs, reformat };
