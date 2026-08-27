// Turning slider positions into one .pak the game loads over its own copies.
//
// Unreal reads paks in priority order and a name ending in _P wins, so the game
// sees our table instead of its own. Its file is untouched underneath, just
// shadowed: delete ours and it reads its own again, and Steam's file check sees
// an extra file rather than a changed one.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { encode } = require('./tables.js');
const game = require('./game.js');

const PAK_NAME = 'DS_ZZZ_CritCombat_P.pak';
const BACKUP_DIR = 'CritCombat-Backups';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function repakExe() { return path.join(__dirname, '..', 'tools', 'repak.exe'); }

function build(files, outDir) {
  if (!files.length) throw new Error('Ползунки стоят на заводских значениях — собирать нечего.');
  const stage = path.join(outDir, 'stage');
  fs.rmSync(stage, { recursive: true, force: true });
  for (const f of files) {
    const dest = path.join(stage, f.mount.replace(/\//g, path.sep));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, encode(f.text, f.enc));
  }
  const out = path.join(outDir, PAK_NAME);
  fs.rmSync(out, { force: true });
  execFileSync(repakExe(), ['pack', '--version', 'V11', stage, out], { encoding: 'utf8' });
  fs.rmSync(stage, { recursive: true, force: true });
  return { pak: out, sha256: sha256(out), size: fs.statSync(out).size, packed: files.map((f) => f.mount) };
}

function installedPath(gameDir) { return path.join(game.paksDir(gameDir), PAK_NAME); }

function install(gameDir, pakPath) {
  const dir = game.paksDir(gameDir);
  if (!fs.existsSync(dir)) throw new Error('Папка Paks не найдена: ' + dir);
  const dest = installedPath(gameDir);
  if (fs.existsSync(dest)) {
    const backups = path.join(dir, BACKUP_DIR);
    fs.mkdirSync(backups, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    // .disabled so a stale build can never be mounted by accident.
    fs.renameSync(dest, path.join(backups, `${PAK_NAME}.${stamp}.disabled`));
  }
  fs.copyFileSync(pakPath, dest);
  if (sha256(dest) !== sha256(pakPath)) throw new Error('Установленный файл не совпал со сборкой.');
  return dest;
}

function uninstall(gameDir) {
  const dest = installedPath(gameDir);
  if (!fs.existsSync(dest)) return false;
  fs.rmSync(dest);
  return true;
}

function installedSha(gameDir) {
  const dest = installedPath(gameDir);
  return fs.existsSync(dest) ? sha256(dest) : null;
}

// Other reward/stat mods edit the same tables, and Unreal cannot merge two paks
// that both replace one asset - the later one simply wins.
function conflicts(gameDir) {
  const dir = game.paksDir(gameDir);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => /_P\.pak$/i.test(n) && n !== PAK_NAME);
}

module.exports = { PAK_NAME, BACKUP_DIR, build, install, uninstall, installedPath, installedSha, conflicts, sha256 };
