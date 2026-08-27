// Local server behind the page. Holds the baselines in memory, answers the
// slider UI, and builds on request. Nothing leaves this machine.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');

const game = require('./lib/game.js');
const levers = require('./lib/levers.js');
const build = require('./lib/build.js');

const APP_DIR = __dirname;
const WEB_DIR = path.join(APP_DIR, 'web');
const CONFIG_PATH = path.join(APP_DIR, 'config.json');
const STATE_PATH = path.join(APP_DIR, 'state.json');
const BUILD_DIR = path.join(APP_DIR, 'builds');

const CFG = loadJson(CONFIG_PATH, { gameDir: '', aesKey: '' });
const SAVED = loadJson(STATE_PATH, { sliders: {}, installed: {} });

let STATE = sanitize(SAVED.sliders);
let INSTALLED = sanitize(SAVED.installed);
let BASE = null;      // baseline tables read out of the game
let ROWS = null;      // which rows belong to the player
let STAMP = '';       // fingerprint of the paks the baselines came from
let LOAD_ERROR = '';

function loadJson(p, fallback) {
  try { return { ...fallback, ...JSON.parse(fs.readFileSync(p, 'utf8')) }; } catch { return { ...fallback }; }
}

function sanitize(raw) {
  const out = {};
  for (const l of levers.ALL) {
    const v = Number((raw || {})[l.id]);
    if (Number.isFinite(v) && v > 0 && v <= l.max) out[l.id] = v;
  }
  return out;
}

function saveState() {
  fs.writeFileSync(STATE_PATH, JSON.stringify({ sliders: STATE, installed: INSTALLED }, null, 2));
}

function gameDir() {
  if (CFG.gameDir && game.looksLikeGame(CFG.gameDir)) return CFG.gameDir;
  const found = game.findGame();
  if (found) { CFG.gameDir = found; fs.writeFileSync(CONFIG_PATH, JSON.stringify(CFG, null, 2)); }
  return found;
}

function loadBaselines() {
  LOAD_ERROR = '';
  const dir = gameDir();
  if (!dir) { LOAD_ERROR = 'Не нашлась установленная DragonSword: Awakening.'; return; }
  try {
    BASE = game.readBaselines(dir, CFG.aesKey || game.DEFAULT_KEY);
    ROWS = game.playerRows(BASE);
    STAMP = game.buildStamp(dir);
  } catch (e) {
    BASE = null; ROWS = null;
    LOAD_ERROR = e.message;
  }
}

function sameSliders(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if ((a[k] ?? levers.VANILLA) !== (b[k] ?? levers.VANILLA)) return false;
  return true;
}

function status() {
  const dir = CFG.gameDir;
  const installed = dir ? build.installedSha(dir) : null;
  return {
    ready: !!BASE,
    error: LOAD_ERROR,
    gameDir: dir || '',
    stamp: STAMP,
    characters: ROWS ? ROWS.characters : [],
    profiles: ROWS ? ROWS.profiles.length : 0,
    installed: !!installed,
    matches: !!installed && sameSliders(STATE, INSTALLED),
    conflicts: dir ? build.conflicts(dir) : [],
    pakName: build.PAK_NAME,
  };
}

function model() {
  return {
    stops: levers.STOPS,
    vanilla: levers.VANILLA,
    groups: levers.GROUPS.map((g) => ({
      id: g.id,
      title: g.title,
      note: g.note || '',
      levers: g.levers.map((l) => ({
        id: l.id, label: l.label, hint: l.hint || '', max: l.max,
        invert: !!l.invert, format: l.format, value: STATE[l.id] ?? levers.VANILLA,
        base: BASE ? levers.sample(BASE, ROWS, l) : null, cap: l.cap ?? null,
      })),
    })),
  };
}

function review() {
  if (!BASE) return { files: [], changes: [] };
  const { files, counts } = levers.apply(BASE, ROWS, STATE);
  const changes = levers.ALL
    .filter((l) => (STATE[l.id] ?? levers.VANILLA) !== levers.VANILLA)
    .map((l) => ({
      id: l.id, label: l.label, factor: STATE[l.id], invert: !!l.invert,
      moved: counts[l.id] || 0,
    }));
  return { files: files.map((f) => f.mount), changes };
}

// --- http -------------------------------------------------------------------

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/state') return send(res, 200, { status: status(), model: model(), review: review() });

    if (p === '/api/set' && req.method === 'POST') {
      const body = await readBody(req);
      const l = levers.BY_ID.get(body.id);
      const v = Number(body.value);
      if (!l || !Number.isFinite(v) || v <= 0 || v > l.max) return send(res, 400, { error: 'плохое значение' });
      if (v === levers.VANILLA) delete STATE[l.id]; else STATE[l.id] = v;
      saveState();
      return send(res, 200, { status: status(), model: model(), review: review() });
    }

    if (p === '/api/reset' && req.method === 'POST') {
      STATE = {};
      let removed = false;
      if (CFG.gameDir) removed = build.uninstall(CFG.gameDir);
      INSTALLED = {};
      saveState();
      return send(res, 200, { removed, status: status(), model: model(), review: review() });
    }

    if (p === '/api/build' && req.method === 'POST') {
      if (!BASE) return send(res, 400, { error: LOAD_ERROR || 'Данные игры не загружены.' });
      const fresh = game.buildStamp(CFG.gameDir);
      if (fresh !== STAMP) { loadBaselines(); if (!BASE) return send(res, 400, { error: LOAD_ERROR }); }
      const { files } = levers.apply(BASE, ROWS, STATE);
      if (!files.length) return send(res, 400, { error: 'Ничего не изменено — собирать нечего.' });
      fs.mkdirSync(BUILD_DIR, { recursive: true });
      const built = build.build(files, BUILD_DIR);
      const dest = build.install(CFG.gameDir, built.pak);
      INSTALLED = { ...STATE };
      saveState();
      return send(res, 200, { ok: true, dest, sha256: built.sha256, size: built.size, packed: built.packed, status: status() });
    }

    if (p === '/api/uninstall' && req.method === 'POST') {
      const removed = CFG.gameDir ? build.uninstall(CFG.gameDir) : false;
      INSTALLED = {};
      saveState();
      return send(res, 200, { removed, status: status() });
    }

    if (p === '/api/reload' && req.method === 'POST') {
      loadBaselines();
      return send(res, 200, { status: status(), model: model(), review: review() });
    }

    if (p === '/api/quit' && req.method === 'POST') {
      send(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 100);
      return;
    }

    // static files
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const file = path.join(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR) || !fs.existsSync(file)) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

loadBaselines();

const PORT = Number(process.env.PORT) || 7561;
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log('DragonSword Crit & Combat Modificator');
  console.log(LOAD_ERROR ? '  ! ' + LOAD_ERROR : '  игра: ' + CFG.gameDir);
  console.log('  открыто: ' + url);
  console.log('  закрыть: Ctrl+C');
  if (!process.env.NO_BROWSER) execFile('cmd', ['/c', 'start', '', url], () => {});
});
