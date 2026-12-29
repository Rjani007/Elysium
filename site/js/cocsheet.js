// The investigator's sheet: its sections and how each is edited. sheet.js passes in the widgets
// (`kit`) and does the saving and redrawing. kit.data is always the current sheet.

import { compareNames, el, int, promptDialog } from './util.js';
import {
  BACKSTORY, CHARS, CHAR_NAMES, CONDITIONS, KEY_CONNECTIONS, canImprove, catalog, characteristic, damages, damageBonus, derive, fifth, freeRefs, groupOf,
  half, isFormula, luck, moneyFor, names, refName, sanity, skillRows, skillValue, specNames, startValue, trained, traitKey, weaponFacts, weaponRow, weaponValue, weapons,
} from './coc.js';

const PICK = ['Roll this', 'Take it out of the dice tray'];
const parts = (v) => `${half(v)}/${fifth(v)}`; // what a Hard and an Extreme success need

/** The sections in order. The rolling sheet at a table (kit.compact) shows only what is rolled. */
export function investigatorSheet(kit) {
  const { compact, copyList, editable, bind, listEditor, numField, numInput, opts, removeBtn, section, textField, traitName, write } = kit;

  // ---------- points and conditions ----------

  /** A number that goes up and down in play: a step at a time, or typed. */
  function counter(label, path, now, max) {
    const step = (by) => (editable ? el('button', {
      class: 'icon-btn small', type: 'button', 'aria-label': by < 0 ? `${label}: one less` : `${label}: one more`, disabled: by < 0 ? now <= 0 : now >= max,
      onclick: () => write(path, now + by),
    }, by < 0 ? '−' : '+') : null);
    return el('span', { class: 'stepper' }, step(-1), numInput(path, 0, max, now, undefined, { class: 'num', 'aria-label': label }), step(1));
  }

  function points() {
    const d = kit.data;
    const row = (name, most, control) => el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, name, most == null ? null : ` / ${most}`), control);
    const pick = (key, label, value) => (compact ? traitName(key, label, value, PICK) : label);
    const points = (label, which) => {
      const now = int(d[which]?.current, 0, 999, 10), most = int(d[which]?.max, 0, 999, 10);
      return row(label, most, counter(label, [which, 'current'], now, Math.max(most, now)));
    };
    const now = sanity(d), top = int(d.san?.max, 0, 99, 99);
    return section(compact ? 'Points' : 'Hit points, Sanity and Luck', el('div', { class: 'trackers counters' },
      points('Hit points', 'hp'), points('Magic points', 'mp'),
      row(pick(traitKey.sanity, 'Sanity', now), top < 99 ? top : null, counter('Sanity', ['san', 'current'], now, Math.max(top, now))),
      row(pick(traitKey.luck, 'Luck', luck(d)), null, counter('Luck', ['luck'], luck(d), 99)),
      el('div', { class: 'conditions' }, CONDITIONS.map(([key, label]) => el('label', { class: `check small${d[key] ? ' on' : ''}` },
        el('input', { type: 'checkbox', checked: !!d[key], disabled: !editable, onchange: (e) => write([key], e.target.checked) }), label))),
      compact ? el('p', { class: 'muted small' }, `Damage bonus ${damageBonus(d)}, Build ${int(d.build, -10, 50, 0)}, Move ${int(d.move, 0, 50, 8)}`) : null));
  }

  /** Works out the points, damage bonus, Build and Move from the characteristics and age. */
  function workOut() {
    const d = kit.data, by = derive({ characteristics: Object.fromEntries(CHARS.map((k) => [k, characteristic(d, k)])), age: int(d.age, 0, 200, 30), ageEffects: d.ageEffects }, catalog);
    const san = Math.max(0, 99 - (skillValue(d, 'Cthulhu Mythos') || 0));
    write(['hp'], { max: by.hpMax, current: Math.min(int(d.hp?.current, 0, 999, by.hpMax), by.hpMax) });
    write(['mp'], { max: by.mpMax, current: Math.min(int(d.mp?.current, 0, 999, by.mpMax), by.mpMax) });
    write(['san'], { start: int(d.san?.start, 0, 99, by.sanStart), max: san, current: Math.min(sanity(d), san) });
    write(['damageBonus'], by.damageBonus);
    write(['build'], by.build);
    write(['move'], by.move);
    if (!trained(d, 'Dodge')) write(['dodge'], by.dodge);
  }
  const derived = () => section('Worked out from the characteristics', el('div', { class: 'row wrap' },
    numField(['hp', 'max'], 'Hit points', 0, 999, 10), numField(['mp', 'max'], 'Magic points', 0, 999, 10),
    numField(['san', 'start'], 'First Sanity', 0, 99, 50), numField(['san', 'max'], 'Most Sanity', 0, 99, 99),
    el('span', { class: 'field narrow' }, textField('damageBonus', 'Damage bonus', { placeholder: '+1d4' })),
    numField(['build'], 'Build', -10, 50, 0), numField(['move'], 'Move', 0, 50, 8)),
  editable ? el('button', { class: 'link-btn small', type: 'button', title: 'From the characteristics, the age and Cthulhu Mythos', onclick: workOut }, '↻ Work them out again') : null);

  // ---------- who they are ----------

  const identity = () => section('Identity', el('div', { class: 'id-grid' },
    textField(['occupation', 'name'], 'Occupation', { list: 'sheet-occupations' }), numField(['age'], 'Age', 0, 200, 30), textField('era', 'Era', { list: 'sheet-eras' }),
    textField('player', 'Player'), textField('sex', 'Sex'), textField('ownLanguage', 'Own language'),
    textField('residence', 'Residence'), textField('birthplace', 'Birthplace'),
    el('datalist', { id: 'sheet-occupations' }, catalog.occupations.map((o) => el('option', { value: o.name }))),
    el('datalist', { id: 'sheet-eras' }, ['1920s', 'Modern'].map((x) => el('option', { value: x })))));

  const characteristics = () => section('Characteristics', el('div', { class: 'char-grid' }, CHARS.map((k) => {
    const v = characteristic(kit.data, k);
    return compact ? el('div', { class: 'char' }, traitName(traitKey.char(k), k, v, PICK), el('strong', {}, String(v)), el('span', { class: 'muted small' }, parts(v)))
      : el('label', { class: 'char', title: CHAR_NAMES[k] }, el('span', {}, k), numInput(['characteristics', k], 0, 999, 50, undefined, { class: 'num', 'aria-label': CHAR_NAMES[k] }),
        el('span', { class: 'muted small' }, parts(v)));
  })));

  // ---------- skills ----------

  /** Changes one skill's line, writing one first if the sheet has none. */
  function setSkill(row, change, wait = 0, shown = null) {
    const list = copyList(kit.data.skills);
    const mine = list.find((s) => String(s?.name ?? '').trim().toLowerCase() === row.name.toLowerCase());
    if (mine) Object.assign(mine, change);
    else list.push({ name: row.name, value: row.value, occupational: false, improve: false, ...change });
    write(['skills'], list, wait, shown);
  }
  const tick = (row) => (canImprove(row.name) ? el(editable ? 'button' : 'span', {
    class: `box${row.improve ? ' box-tick' : ''}`, type: editable ? 'button' : null, 'aria-pressed': editable ? String(row.improve) : null,
    'aria-label': `${row.name}: marked to improve`, title: row.improve ? 'Marked: it may improve in the next development phase' : 'Mark it to improve',
    onclick: editable ? () => setSkill(row, { improve: !row.improve }) : null,
  }, row.improve ? '✓' : '') : el('span', { class: 'box-none' }));

  let find = ''; // what the skill search holds, through every redraw
  function searchBox(list) {
    const show = () => {
      const q = find.trim().toLowerCase();
      for (const r of list.querySelectorAll('[data-skill]')) r.hidden = !!q && !r.dataset.skill.includes(q);
      for (const g of list.querySelectorAll('.skill-group')) g.hidden = ![...g.querySelectorAll('[data-skill]')].some((r) => !r.hidden);
    };
    show();
    return el('input', { type: 'search', class: 'skill-find', placeholder: 'Find a skill…', 'aria-label': 'Find a skill', value: find, oninput: (e) => { find = e.target.value; show(); } });
  }

  function rollingSkills() {
    const all = skillRows(kit.data);
    const line = (r) => el('div', { class: 'trait-row', dataset: { skill: r.name.toLowerCase() } },
      el('span', { class: 'row tight' }, tick(r), traitName(traitKey.skill(r.name), r.name, r.value, PICK)),
      el('span', { class: 'skill-value' }, el('strong', {}, String(r.value)), el('span', { class: 'muted small' }, parts(r.value))));
    const group = (title, rows) => (rows.length ? el('div', { class: 'skill-group' }, el('h4', {}, title), rows.map(line)) : null);
    const list = el('div', { class: 'stack-tight' }, group('Trained', all.filter((r) => r.trained)), group('Everything else', all.filter((r) => !r.trained)));
    return section('Skills', list, searchBox(list), 'skills');
  }

  function skills() {
    const part = kit.part;
    const line = (r) => {
      const facts = el('span', { class: 'muted small' }, parts(r.value));
      const value = el('input', { type: 'number', min: 0, max: 999, class: 'num', value: r.value, disabled: !editable, 'aria-label': r.name, title: `Everyone starts at ${r.base}` });
      const save = () => { const n = int(value.value, 0, 999, r.base); facts.textContent = parts(n); if (n !== r.value) { r.value = n; setSkill(r, { value: n }, 700, part); } return n; };
      value.addEventListener('input', () => { if (value.value !== '') save(); });
      value.addEventListener('change', () => { value.value = save(); });
      return el('div', { class: `trait-row${r.trained ? '' : ' untrained'}`, dataset: { skill: r.name.toLowerCase() } },
        el('span', { class: 'row tight' }, tick(r),
          el('span', { class: 'trait-name' }, r.name, r.occupational ? el('span', { class: 'occ', title: 'Part of the occupation' }, ' ●') : null)),
        el('span', { class: 'skill-value' },
          r.trained && !r.listed ? removeBtn(() => write(['skills'], copyList(kit.data.skills).filter((s) => String(s?.name ?? '').trim() !== r.name)), r.name) : null, value, facts));
    };
    const list = el('div', { class: 'skill-grid' }, skillRows(kit.data).map(line));
    return section('Skills', el('div', { class: 'stack' }, list, editable ? el('div', { class: 'row wrap' }, addSkill(), el('span', { class: 'muted small' }, '● part of the occupation, ☐ marked to improve')) : null), searchBox(list), 'skills');
  }

  function addSkill() {
    const { groups, uncommon } = freeRefs(catalog, kit.data.era);
    const pick = el('select', { 'aria-label': 'Add a skill', async onchange() {
      const ref = pick.value;
      pick.value = '';
      let name = ref;
      if (ref === '*') name = await promptDialog('A skill of your own', { placeholder: 'What is it called?', ok: 'Add' });
      else if (groups.includes(ref)) {
        const group = groupOf(ref);
        name = refName(ref, await promptDialog(`${group}: which kind?`, { options: specNames(group, catalog), placeholder: specNames(group, catalog)[0] ?? '', ok: 'Add' }), catalog);
      }
      if (name && !trained(kit.data, name)) setSkill({ name, value: startValue(kit.data, name) ?? 1 }, {});
    } }, el('option', { value: '' }, '+ Add a skill…'),
    el('optgroup', { label: 'With a kind of its own' }, groups.map((g) => el('option', { value: g }, `${groupOf(g)}…`))),
    el('optgroup', { label: 'Uncommon' }, uncommon.map((u) => el('option', { value: u }, u))),
    el('option', { value: '*' }, 'Something else…'));
    return pick;
  }

  // ---------- weapons ----------

  const rollingWeapons = () => section('Weapons', el('div', { class: 'disc-list' }, weapons(kit.data).map((w) => {
    const v = weaponValue(kit.data, w);
    return el('div', { class: 'disc' },
      el('div', { class: 'trait-row' }, traitName(traitKey.weapon(w.name), w.name, v, PICK), el('span', { class: 'skill-value' }, el('strong', {}, String(v)), el('span', { class: 'muted small' }, parts(v)))),
      el('div', { class: 'power' }, el('span', { class: 'muted small' }, weaponFacts(w)),
        el('span', { class: 'row tight' }, damages(w).map((f) => (isFormula(f) && opts.onDamage
          ? el('button', { class: 'btn btn-tiny', type: 'button', title: `Damage of ${w.name}`, onclick: () => opts.onDamage(w, f) }, `🎲 ${f}`) : el('span', { class: 'small' }, f))))));
  })));

  function weaponList() {
    const FIGHTING = /^(fighting|firearms|throw)/i;
    const known = [...new Set([...catalog.weapons.map((w) => w.skill), 'Throw', ...names(kit.data.skills).filter((n) => FIGHTING.test(n))])].sort(compareNames);
    const pick = editable ? el('select', { 'aria-label': 'Add a weapon from the list', onchange() {
      const w = catalog.weapons.find((x) => x.name === pick.value);
      pick.value = '';
      if (w) write(['weapons'], [...copyList(kit.data.weapons), weaponRow(w, kit.data, catalog)]);
    } }, el('option', { value: '' }, '+ From the list…'), known.map((s) => {
      const mine = catalog.weapons.filter((w) => w.skill === s);
      return mine.length ? el('optgroup', { label: s }, mine.map((w) => el('option', { value: w.name }, `${w.name} (${w.damage})`))) : null;
    })) : null;
    return listEditor('weapons', {
      title: 'Weapons', empty: 'Bare hands only: 1D3 plus the damage bonus.', addLabel: '+ Weapon of your own', more: pick,
      legend: el('div', { class: 'weapon-edit weapon-legend muted', 'aria-hidden': 'true' }, ['Weapon', 'Skill', 'Chance', 'Damage', 'Range', 'Attacks', 'Ammo', 'Malf.'].map((x) => el('span', {}, x))),
      blank: () => ({ name: '', skill: skillValue(kit.data, 'Fighting (Brawl)'), skillName: 'Fighting (Brawl)', damage: '1D3+DB', range: 'Touch', attacks: '1', ammo: '', malf: '' }),
      renderRow: (w, i, save, remove) => {
        // the label shows on a narrow screen only, where the legend has no columns to stand over
        const cell = (label, ...controls) => el('label', { class: 'cell' }, el('span', {}, label), controls);
        const box = (key, label) => cell(label, bind(el('input', { value: w[key] ?? '', 'aria-label': label }), w, key, save));
        const own = bind(el('input', { type: 'number', min: 0, max: 999, class: 'num', value: int(w.skill, 0, 999, 0), 'aria-label': 'Chance to hit' }), w, 'skill', save, { number: 999 });
        const follows = el('span', { class: 'small' });
        const skill = el('select', { 'aria-label': 'Skill it is used with', disabled: !editable, onchange() {
          if (skill.value) { w.skillName = skill.value; w.skill = skillValue(kit.data, w.skillName) ?? 0; own.value = w.skill; } else delete w.skillName;
          show();
          save();
        } }, el('option', { value: '' }, 'its own number'), [...new Set([...known, w.skillName].filter(Boolean))].map((n) => el('option', { value: n, selected: n === w.skillName }, n)));
        const show = () => { own.hidden = !!w.skillName; follows.hidden = !w.skillName; follows.textContent = `${weaponValue(kit.data, w)}%`; };
        show();
        return el('div', { class: 'weapon-edit' }, box('name', 'Weapon'), cell('Skill', skill), cell('Chance', own, follows),
          box('damage', 'Damage'), box('range', 'Range'), box('attacks', 'Attacks'), box('ammo', 'Ammo'), box('malf', 'Malfunction'), removeBtn(remove, w.name || 'weapon'));
      },
    });
  }

  // ---------- belongings, backstory, development ----------

  /** A list kept as one thing to a line. */
  function lines(key, label, placeholder, make) {
    const part = kit.part;
    const box = el('textarea', { rows: 4, placeholder, disabled: !editable }, names(kit.data[key]).join('\n'));
    box.addEventListener('input', () => write([key], box.value.split('\n').map((x) => x.trim()).filter(Boolean).map(make), 700, part));
    return el('label', { class: 'field wide', dataset: { keys: key } }, el('span', {}, label), box);
  }
  function belongings() {
    const fromCredit = () => {
      const m = moneyFor(catalog, kit.data.era, skillValue(kit.data, 'Credit Rating'));
      if (m) for (const [key, value] of [['cash', m.cash], ['spendingLevel', m.spending], ['assets', m.assets]]) write([key], value);
    };
    return section('Gear and money', el('div', { class: 'id-grid' },
      textField('cash', 'Cash'), textField('spendingLevel', 'Spending level'), textField('assets', 'Assets'),
      lines('gear', 'Gear and possessions, one to a line', 'A lantern\nA notebook', (name) => ({ name }))),
    editable ? el('button', { class: 'link-btn small', type: 'button', title: 'What the Credit Rating means in this era', onclick: fromCredit }, '↻ Money from Credit Rating') : null);
  }
  const backstory = () => section('Backstory', el('div', { class: 'two-col' },
    BACKSTORY.map(([key, label]) => textField(['backstory', key], label, { multiline: true, wide: key === 'story', rows: key === 'story' ? 6 : 2 }))), keyConnection());
  function keyConnection() {
    const pick = el('select', { 'aria-label': 'Key connection', disabled: !editable, onchange: () => write(['keyConnection'], pick.value) },
      el('option', { value: '' }, 'none yet'), KEY_CONNECTIONS.map(([key, label]) => el('option', { value: key, selected: key === kit.data.keyConnection }, label)));
    return el('label', { class: 'small inline-field', title: 'The most important entry. It can help the investigator recover Sanity.' }, 'Key connection', pick);
  }
  const fellows = () => section('Fellow investigators', lines('fellows', 'One to a line', 'Gladys Pruitt, the journalist', (name) => name));

  function development() {
    const marked = skillRows(kit.data).filter((r) => r.improve).map((r) => r.name);
    const last = Array.isArray(kit.data.development?.log) ? kit.data.development.log.at(-1) : null;
    return section('Development', el('div', { class: 'stack-tight' },
      el('p', { class: 'small' }, marked.length ? `Marked to improve: ${marked.join(', ')}.` : 'No skill is marked to improve.'),
      el('p', { class: 'muted small' }, 'A success at the table marks a skill. Roll the improvement checks between sessions, under Development in the dice tray.'),
      last?.results?.length ? el('ul', { class: 'ledger' }, last.results.map((r) => el('li', { class: 'small muted' },
        r.skipped ? `${r.name}: never improves this way` : `${r.name}: rolled ${r.roll} against ${r.before}${r.gain ? `, +${r.gain}, now ${r.after}` : ', no change'}`))) : null));
  }

  const notes = () => section('Notes', textField('notes', 'Anything else worth remembering', { multiline: true, wide: true }));

  return compact ? [points, characteristics, rollingWeapons, rollingSkills]
    : [identity, characteristics, points, derived, skills, weaponList, belongings, backstory, fellows, development, notes];
}
