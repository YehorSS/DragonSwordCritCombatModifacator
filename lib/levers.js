// What each slider actually moves.
//
// A lever names a field, the table it lives in, and which rows count. Nothing
// here knows about the UI: the same definitions drive the page, the review
// list and the build, so the three can never disagree.
const { rowSpans, patchJsonField, patchXmlAttr } = require('./tables.js');

// Slider stops. Position 3 is vanilla and is the only one that writes nothing.
const STOPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5, 10, 20];
const VANILLA = 1;

const GROUPS = [
  {
    id: 'crit',
    title: 'Критический удар',
    note: 'Базовые криты персонажа. Общие для всех играбельных героев — стартовых наборов характеристик в игре всего два.',
    levers: [
      {
        id: 'crit_chance',
        label: 'Шанс крита',
        hint: 'Базово 5%. Потолок — 100%, выше игра не поднимет.',
        format: 'percent',
        cap: 1,
        max: 20,
        edits: [{ table: 'StatDefaultData', field: 'Default_Critical_Per', rows: 'profiles' }],
      },
      {
        id: 'crit_dmg',
        label: 'Урон крита',
        hint: 'Базово +50% сверх обычного удара.',
        format: 'percent',
        max: 20,
        edits: [{ table: 'StatDefaultData', field: 'Default_CriticalDmg_Per', rows: 'profiles' }],
      },
      {
        id: 'crit_resist',
        label: 'Сопротивление криту',
        hint: 'Базово 0.95 и упирается в 1.0 — запас крошечный, ползунок почти ничего не даст.',
        format: 'raw',
        cap: 1,
        max: 2,
        edits: [{ table: 'StatDefaultData', field: 'Default_CriticalResist_Per', rows: 'profiles' }],
      },
      {
        id: 'crit_adjust',
        label: 'Крит по разнице уровней',
        hint: 'Поправка к криту, когда цель другого уровня. Экспериментально: смысл значений игра нигде не объясняет.',
        format: 'raw',
        max: 10,
        edits: [{ table: 'BattleAdjustData', field: 'Critical_Adjust', rows: 'all' }],
      },
    ],
  },
  {
    id: 'attack',
    title: 'Атака и урон',
    note: 'Стартовая атака персонажа и множители урона у каждого приёма в комбо-таблицах.',
    levers: [
      {
        id: 'atk_base',
        label: 'Базовая атака',
        hint: 'Базово 70 и 79 — стартовая атака до экипировки.',
        format: 'raw',
        max: 20,
        edits: [{ table: 'StatDefaultData', field: 'Default_Attack', rows: 'profiles' }],
      },
      {
        id: 'skill_dmg',
        label: 'Урон приёмов',
        hint: 'Вес урона каждого удара в комбо — 4795 строк по всем героям.',
        format: 'raw',
        max: 20,
        edits: [{ table: 'PCComboLevelData', field: 'AttackWeight', rows: 'comboIds' }],
      },
    ],
  },
  {
    id: 'survive',
    title: 'Живучесть',
    levers: [
      {
        id: 'hp',
        label: 'Здоровье',
        hint: 'Базово 346 и 431.',
        format: 'raw',
        max: 20,
        edits: [{ table: 'StatDefaultData', field: 'Default_HP', rows: 'profiles' }],
      },
      {
        id: 'def',
        label: 'Защита',
        hint: 'Базово 13 и 15.',
        format: 'raw',
        max: 20,
        edits: [{ table: 'StatDefaultData', field: 'Default_Defence', rows: 'profiles' }],
      },
      {
        id: 'superarmor',
        label: 'Супер-броня',
        hint: 'Порог, после которого героя сбивают с ног. У каждого героя своё значение.',
        format: 'raw',
        max: 10,
        edits: [{ table: 'PCStatData', field: 'SuperArmorValue', rows: 'statRows' }],
      },
    ],
  },
  {
    id: 'tempo',
    title: 'Темп боя',
    levers: [
      {
        id: 'cooldown',
        label: 'Перезарядка',
        hint: '×2 означает вдвое короче. Затрагивает 2689 приёмов, у остальных перезарядки нет.',
        format: 'raw',
        invert: true,
        max: 10,
        edits: [{ table: 'PCComboLevelData', field: 'CoolTime', rows: 'comboIds' }],
      },
      {
        id: 'movespeed',
        label: 'Скорость передвижения',
        hint: 'Базово 600. Выше ×2 анимации и камера начинают отставать.',
        format: 'raw',
        max: 3,
        edits: [{ table: 'PCStatData', field: 'MoveSpeed', rows: 'statRows' }],
      },
    ],
  },
];

const ALL = GROUPS.flatMap((g) => g.levers.map((l) => ({ ...l, group: g.id })));
const BY_ID = new Map(ALL.map((l) => [l.id, l]));

function rowsFor(spec, rows) {
  if (spec === 'all') return null;
  return rows[spec] || [];
}

// Turn a slider factor into the function that rewrites one number.
function transform(lever, factor) {
  return (value) => {
    if (value === 0) return null;                    // nothing to scale
    let next = lever.invert ? value / factor : value * factor;
    if (lever.cap != null) next = Math.min(next, lever.cap);
    return next;
  };
}

// Apply the whole slider state to the baseline text. Returns the files that
// actually changed, plus a per-lever count of the numbers moved.
function apply(baselines, rows, state) {
  const texts = {};
  const counts = {};
  const touched = new Set();

  const textOf = (kind, name) => {
    const k = `${kind}:${name}`;
    if (!(k in texts)) texts[k] = (kind === 'xml' ? baselines.xml : baselines.tables)[name].text;
    return texts[k];
  };

  for (const lever of ALL) {
    const factor = Number(state[lever.id] ?? VANILLA);
    if (!factor || factor === VANILLA) continue;
    const fn = transform(lever, factor);
    let moved = 0;

    for (const edit of lever.edits) {
      const wanted = rowsFor(edit.rows, rows);

      // .table - splice inside each targeted row's own span.
      let text = textOf('table', edit.table);
      if (wanted === null) {
        const [next, n] = patchJsonField(text, 0, text.length, edit.field, fn);
        text = next; moved += n;
      } else {
        const spans = rowSpans(text);
        // Later rows first, so earlier offsets stay valid as the text shifts.
        const targets = wanted.map((k) => spans.get(String(k))).filter(Boolean).sort((a, b) => b[0] - a[0]);
        for (const [from, to] of targets) {
          const [next, n] = patchJsonField(text, from, to, edit.field, fn);
          text = next; moved += n;
        }
      }
      texts[`table:${edit.table}`] = text;
      touched.add(`table:${edit.table}`);

      // .xml - same edit, matched by the row's own key attribute.
      const idAttr = XML_KEY[edit.table];
      const want = wanted === null ? null : new Set(wanted.map(String));
      const picker = want === null ? null : (attrs) => want.has(String(attrs[idAttr]));
      const [xnext] = patchXmlAttr(textOf('xml', edit.table), edit.field, fn, picker);
      texts[`xml:${edit.table}`] = xnext;
      touched.add(`xml:${edit.table}`);
    }
    if (moved) counts[lever.id] = moved;
  }

  const files = [];
  for (const key of touched) {
    const [kind, name] = key.split(':');
    const src = (kind === 'xml' ? baselines.xml : baselines.tables)[name];
    if (texts[key] === src.text) continue;           // lever cancelled out
    files.push({ mount: src.mount, text: texts[key], enc: src.enc, name: src.name });
  }
  return { files, counts };
}

// One representative baseline number per lever, so the page can show what a
// factor turns into rather than just "x2".
function sample(baselines, rows, lever) {
  const edit = lever.edits[0];
  const text = baselines.tables[edit.table].text;
  const wanted = rowsFor(edit.rows, rows);
  let from = 0, to = text.length;
  if (wanted !== null) {
    const spans = rowSpans(text);
    const span = wanted.map((k) => spans.get(String(k))).find(Boolean);
    if (span) [from, to] = span;
  }
  // Zeros are common and a slider cannot move them, so show the first row that
  // actually carries a value.
  const re = new RegExp(`"${edit.field}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`, 'g');
  const region = text.slice(from, to);
  let m, first = null;
  while ((m = re.exec(region))) {
    const v = Number(m[1]);
    if (first === null) first = v;
    if (v !== 0) return v;
  }
  return first;
}

// Which attribute identifies a row in each table's XML mirror.
const XML_KEY = {
  StatDefaultData: 'ID',
  PCStatData: 'ID',
  PCComboLevelData: 'ComboID',
  BattleAdjustData: 'ID',
};

module.exports = { GROUPS, ALL, BY_ID, STOPS, VANILLA, apply, sample };
