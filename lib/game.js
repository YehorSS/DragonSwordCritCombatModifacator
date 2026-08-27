// Finding the game, and reading its tables straight out of the installed paks.
//
// Nothing is shipped with this tool and nothing is cached between runs: the
// baseline every slider works from is whatever is on disk right now. A game
// patch therefore cannot leave us editing a stale copy of a table - the failure
// that has bitten other mods for this game.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pak = require('./pak.js');
const { decode } = require('./tables.js');

// Published by the modding community for this build; also lives in the game's
// own executable. Overridable from config.json if a patch ever rotates it.
const DEFAULT_KEY = '0x263479C442D45B7EEDE7B3A36BBB3C3B39EF9178A2F82AB694FB410AB15E01AD';

const TABLE_PAK = 'pakchunk108-WindowsClient.pak';
const XML_PAK = 'pakchunk109-WindowsClient.pak';

const TABLE_DIR = 'DS/Content/Design/GameData';
const XML_DIR = 'DS/Content/__GeneratedGameData__/Server/XML/GameData';

// Everything a slider can reach, plus the two tables consulted to work out
// which rows belong to a player character.
const NEEDED = ['StatDefaultData', 'PCStatData', 'PCComboLevelData', 'BattleAdjustData'];
const CONTEXT = ['PCCharacterData', 'StringData_en', 'StringData_ru'];

function paksDir(gameDir) { return path.join(gameDir, 'DS', 'Content', 'Paks'); }

function looksLikeGame(dir) {
  try { return fs.statSync(paksDir(dir)).isDirectory(); } catch { return false; }
}

function steamRoot() {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      '(Get-ItemProperty HKCU:\\Software\\Valve\\Steam -ErrorAction Stop).SteamPath'],
      { encoding: 'utf8', timeout: 15000 });
    const p = out.trim();
    if (p) return p.replace(/\//g, '\\');
  } catch { /* fall through to the drive sweep */ }
  return null;
}

function libraryFolders() {
  const roots = [];
  const steam = steamRoot();
  if (steam) roots.push(steam);
  const vdfRoots = [];
  for (const r of roots) {
    const vdf = path.join(r, 'steamapps', 'libraryfolders.vdf');
    try {
      const txt = fs.readFileSync(vdf, 'utf8');
      const re = /"path"\s*"([^"]+)"/g;
      let m;
      while ((m = re.exec(txt))) vdfRoots.push(m[1].replace(/\\\\/g, '\\'));
    } catch { /* no library list; the sweep below still applies */ }
  }
  for (const r of roots) vdfRoots.push(r);
  // Last resort: the obvious spots on every fixed drive.
  for (const d of 'CDEFGH') {
    vdfRoots.push(`${d}:\\SteamGames`, `${d}:\\Steam`, `${d}:\\SteamLibrary`, `${d}:\\Program Files (x86)\\Steam`);
  }
  return [...new Set(vdfRoots)];
}

function findGame() {
  for (const root of libraryFolders()) {
    const common = path.join(root, 'steamapps', 'common');
    let names;
    try { names = fs.readdirSync(common); } catch { continue; }
    for (const n of names) {
      if (!/dragonsword/i.test(n.replace(/\s+/g, ''))) continue;
      const dir = path.join(common, n);
      if (looksLikeGame(dir)) return dir;
    }
  }
  return null;
}

function buildStamp(gameDir) {
  // Two files a patch always touches; enough to tell the user their game moved.
  const parts = [];
  for (const f of [TABLE_PAK, XML_PAK]) {
    try {
      const st = fs.statSync(path.join(paksDir(gameDir), f));
      parts.push(`${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch { parts.push('missing'); }
  }
  return parts.join('|');
}

// Pull the tables we need out of the two paks that hold them.
function readBaselines(gameDir, keyHex) {
  const key = keyHex || DEFAULT_KEY;
  const out = { tables: {}, xml: {}, context: {} };
  const wantTable = new Set([...NEEDED, ...CONTEXT].map((n) => `${n}.table`));
  const wantXml = new Set(NEEDED.map((n) => `${n}.xml`));

  const tp = pak.open(path.join(paksDir(gameDir), TABLE_PAK), key);
  try {
    for (const f of tp.files) {
      const name = f.path.split('/').pop();
      if (!wantTable.has(name)) continue;
      const buf = pak.readFile(tp, f);
      const stem = name.replace(/\.table$/, '');
      const rec = { name, buf, mount: `${TABLE_DIR}/${name}`, ...decode(buf) };
      if (CONTEXT.includes(stem)) out.context[stem] = rec; else out.tables[stem] = rec;
    }
  } finally { pak.close(tp); }

  const xp = pak.open(path.join(paksDir(gameDir), XML_PAK), key);
  try {
    for (const f of xp.files) {
      const name = f.path.split('/').pop();
      if (!wantXml.has(name)) continue;
      const buf = pak.readFile(xp, f);
      out.xml[name.replace(/\.xml$/, '')] = { name, buf, mount: `${XML_DIR}/${name}`, ...decode(buf) };
    }
  } finally { pak.close(xp); }

  for (const n of NEEDED) {
    if (!out.tables[n]) throw new Error(`в паках игры не нашлась таблица ${n}.table`);
    if (!out.xml[n]) throw new Error(`в паках игры не нашлась ${n}.xml`);
  }

  // Prove the round trip before anything is edited: re-encode each file exactly
  // as read and require it back byte for byte. If that fails, the encoding
  // handling is wrong and a build would corrupt the file rather than tune it.
  const { encode } = require('./tables.js');
  for (const rec of [...Object.values(out.tables), ...Object.values(out.xml), ...Object.values(out.context)]) {
    if (!encode(rec.text, rec.enc).equals(rec.buf)) {
      throw new Error(`${rec.name}: файл не воспроизводится байт-в-байт, сборка отменена`);
    }
  }
  return out;
}

// Which rows are the player's. Worked out from the game's own data rather than
// hard-coded, so a patch that adds a character is picked up for free.
function playerRows(baselines) {
  const chars = JSON.parse(baselines.context.PCCharacterData.text).Data;
  const profiles = new Set(), statRows = new Set(), comboIds = new Set();
  const names = [];
  const strings = (() => {
    try { return JSON.parse(baselines.context.StringData_en.text).Data; } catch { return {}; }
  })();
  for (const r of Object.values(chars)) {
    if (!r.IsUserCharacter) continue;
    if (r.StatDefault_ID != null) profiles.add(String(r.StatDefault_ID));
    if (r.StatTableID != null) statRows.add(String(r.StatTableID));
    if (r.ComboTableID != null) comboIds.add(String(r.ComboTableID));
    const s = strings[r.Name];
    names.push((s && s.SourceString) || r.Memo || String(r.ID));
  }
  return {
    profiles: [...profiles],
    statRows: [...statRows],
    comboIds: [...comboIds],
    characters: [...new Set(names)].sort(),
  };
}

module.exports = {
  DEFAULT_KEY, TABLE_PAK, XML_PAK, TABLE_DIR, XML_DIR, NEEDED,
  paksDir, looksLikeGame, findGame, buildStamp, readBaselines, playerRows,
};
