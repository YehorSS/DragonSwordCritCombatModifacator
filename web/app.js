let MODEL = null;
let STATUS = null;

const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const res = await fetch(path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { method: path.startsWith('/api/') && path !== '/api/state' ? 'POST' : 'GET' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'ошибка сервера');
  return data;
}

function toast(text, bad) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 6000);
}

const fmtFactor = (f) => (f === 1 ? 'Ориг.' : '×' + String(f).replace('.', ','));

// What the number actually becomes, so the factor is never the only thing shown.
function effect(lever) {
  if (lever.base == null) return '';
  const f = lever.value;
  let next = lever.invert ? lever.base / f : lever.base * f;
  if (lever.cap != null) next = Math.min(next, lever.cap);
  const show = (v) => (lever.format === 'percent'
    ? (v * 100).toFixed(v * 100 < 10 ? 1 : 0) + '%'
    : (Number.isInteger(lever.base) ? Math.round(v) : Number(v.toFixed(3))));
  if (f === 1) return `сейчас ${show(lever.base)}`;
  const capped = lever.cap != null && (lever.invert ? lever.base / f : lever.base * f) > lever.cap;
  return `${show(lever.base)} → ${show(next)}${capped ? ' (упёрлось в потолок)' : ''}`;
}

function slider(lever, onPick) {
  const stops = MODEL.stops.filter((s) => s <= lever.max);
  const wrap = document.createElement('div');
  wrap.className = 'slider';
  const range = document.createElement('input');
  range.type = 'range';
  range.min = 0;
  range.max = stops.length - 1;
  range.step = 1;
  range.value = Math.max(0, stops.indexOf(lever.value));
  const ticks = document.createElement('div');
  ticks.className = 'ticks';
  stops.forEach((s, i) => {
    const t = document.createElement('span');
    t.textContent = fmtFactor(s);
    if (s === lever.value) t.className = 'on';
    t.onclick = () => onPick(s);
    ticks.append(t);
  });
  range.oninput = () => onPick(stops[Number(range.value)]);
  wrap.append(range, ticks);
  return wrap;
}

async function setLever(id, value) {
  const data = await api('/api/set', { id, value });
  render(data);
}

function render(data) {
  MODEL = data.model;
  STATUS = data.status;
  renderStatus();
  renderGroups();
  renderReview(data.review);
}

function renderStatus() {
  const s = STATUS;
  const bits = [];
  bits.push(s.ready
    ? `<span><span class="dot">●</span> данные игры прочитаны</span>`
    : `<span><span class="dot bad">●</span> данные не прочитаны</span>`);
  if (s.ready) bits.push(`<span>героев: <b>${s.characters.length}</b></span>`);
  bits.push(s.installed
    ? (s.matches
      ? `<span><span class="dot">●</span> мод установлен</span>`
      : `<span><span class="dot bad">●</span> установлен со старыми настройками</span>`)
    : `<span><span class="dot off">●</span> мод не установлен</span>`);
  $('status').innerHTML = bits.join('');

  const notes = [];
  if (s.error) notes.push(s.error);
  if (s.conflicts.length) {
    notes.push(`В папке Paks есть другие моды: ${s.conflicts.join(', ')}. `
      + 'Unreal не умеет объединять два пака, правящих одну таблицу, — если они трогают те же таблицы, победит один.');
  }
  const banner = $('banner');
  banner.classList.toggle('hidden', !notes.length);
  banner.innerHTML = notes.map((n) => `<div>${n}</div>`).join('');
  $('build').disabled = !s.ready;
}

function renderGroups() {
  const root = $('groups');
  root.textContent = '';
  for (const g of MODEL.groups) {
    const box = document.createElement('section');
    box.className = 'group';
    const h = document.createElement('h2');
    h.textContent = g.title;
    box.append(h);
    if (g.note) {
      const n = document.createElement('p');
      n.className = 'note';
      n.textContent = g.note;
      box.append(n);
    }
    for (const l of g.levers) {
      const row = document.createElement('div');
      row.className = 'lever';
      const left = document.createElement('div');
      left.innerHTML = `<div class="name"></div><div class="hint"></div><div class="effect"></div>`;
      left.querySelector('.name').textContent = l.label;
      left.querySelector('.hint').textContent = l.hint;
      const eff = left.querySelector('.effect');
      eff.textContent = effect(l);
      if (l.value === MODEL.vanilla) eff.classList.add('same');
      row.append(left, slider(l, (v) => setLever(l.id, v)));
      box.append(row);
    }
    root.append(box);
  }

  // Master slider drives every lever that can reach the picked stop.
  const holder = $('master-slider');
  holder.textContent = '';
  const all = MODEL.groups.flatMap((g) => g.levers);
  const same = all.every((l) => l.value === all[0].value) ? all[0].value : null;
  const pseudo = { value: same ?? MODEL.vanilla, max: Math.max(...all.map((l) => l.max)), base: null, cap: null };
  holder.append(slider(pseudo, async (v) => {
    for (const l of all) await api('/api/set', { id: l.id, value: Math.min(v, l.max) });
    render(await api('/api/state'));
  }));
  if (same === null) {
    const mixed = document.createElement('div');
    mixed.className = 'ticks';
    mixed.style.color = 'var(--dim)';
    mixed.textContent = 'Ползунки стоят по-разному';
    holder.append(mixed);
  }
}

function renderReview(review) {
  const root = $('review');
  if (!review.changes.length) {
    root.innerHTML = '<div class="none">Всё на заводских значениях — собирать нечего.</div>';
    return;
  }
  const ul = document.createElement('ul');
  for (const c of review.changes) {
    const li = document.createElement('li');
    const how = c.invert ? `короче в ${String(c.factor).replace('.', ',')} раза` : fmtFactor(c.factor);
    li.textContent = `${c.label} — ${how} (${c.moved} чисел)`;
    ul.append(li);
  }
  root.textContent = '';
  root.append(ul);
  const files = document.createElement('div');
  files.className = 'files';
  files.textContent = 'В пак попадёт: ' + review.files.map((f) => f.split('/').pop()).join(', ');
  root.append(files);
}

async function guard(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; renderStatus(); }
}

$('build').onclick = (e) => guard(e.target, async () => {
  const r = await api('/api/build', {});
  STATUS = r.status;
  toast(`Готово: ${r.packed.length} файлов, ${(r.size / 1024).toFixed(0)} КБ. Закрой окно и запускай игру.`);
});

$('reset').onclick = (e) => guard(e.target, async () => {
  const r = await api('/api/reset', {});
  render(r);
  toast(r.removed ? 'Всё сброшено, мод удалён из игры.' : 'Всё сброшено до заводских значений.');
});

$('uninstall').onclick = (e) => guard(e.target, async () => {
  const r = await api('/api/uninstall', {});
  STATUS = r.status;
  toast(r.removed ? 'Мод удалён из игры.' : 'Мод и не был установлен.');
});

$('quit').onclick = (e) => guard(e.target, async () => {
  await api('/api/quit', {});
  document.body.innerHTML = '<main style="padding:40px">Сервер остановлен — можно закрыть вкладку.</main>';
});

api('/api/state').then(render).catch((e) => toast(e.message, true));
