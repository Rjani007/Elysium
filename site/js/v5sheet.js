// The Vampire sheet: what its sections show and how each is edited. sheet.js lends the
// widgets (`kit`) and does the saving and redrawing; kit.data is always the sheet as it is now.

import { el } from './util.js';
import {
  ATTR_GROUPS, SKILL_GROUPS, SKILLS, DISCIPLINES, CLANS, cap, int, healthMax, willpowerMax, track,
  hunger, humanity, stains, bloodPotency, surgeDice, traitKey,
} from './v5.js';

/** The sections in order. The rolling sheet at a table (kit.compact) shows only what is rolled. */
export function vampireSheet(kit) {
  const { compact, copyList, dots, editable, bind, listEditor, numField, opts, ratingDots, removeBtn, section, setNum, textField, traitName, write } = kit;

  // Damage track: aggravated boxes (X) first, then superficial (/), then empty.
  // A click on an empty box adds superficial, on a superficial box makes it aggravated,
  // on an aggravated box heals it.
  function damage(which, label) {
    const max = which === 'health' ? healthMax(kit.data) : willpowerMax(kit.data);
    const t = track(kit.data, which);
    const boxes = el('span', { class: 'track', role: 'group', 'aria-label': `${label}: ${t.superficial} superficial, ${t.aggravated} aggravated of ${max}` });
    for (let i = 0; i < max; i++) {
      const state = i < t.aggravated ? 'agg' : i < t.aggravated + t.superficial ? 'sup' : 'ok';
      const box = el(editable ? 'button' : 'span', {
        class: `box box-${state}`, type: editable ? 'button' : null,
        'aria-label': `${label} box ${i + 1}: ${{ ok: 'undamaged', sup: 'superficial', agg: 'aggravated' }[state]}`,
      }, state === 'agg' ? '✕' : state === 'sup' ? '╱' : '');
      if (editable) {
        box.addEventListener('click', () => {
          let { superficial: s, aggravated: a } = t;
          if (state === 'ok') { if (s + a < max) s++; } else if (state === 'sup') { s--; a++; } else a--;
          write([which], { superficial: s, aggravated: a });
        });
      }
      boxes.append(box);
    }
    return boxes;
  }

  function humanityTrack() {
    const h = humanity(kit.data), st = stains(kit.data);
    const boxes = el('span', { class: 'track humanity', role: 'group', 'aria-label': `Humanity ${h}, ${st} stains` });
    for (let i = 1; i <= 10; i++) {
      const filled = i <= h, stained = i > 10 - st;
      const box = el(editable ? 'button' : 'span', {
        class: `box${filled ? ' box-filled' : ''}${stained ? ' box-stain' : ''}`, type: editable ? 'button' : null,
        'aria-label': `Humanity ${i}${filled ? '' : ' (empty)'}${stained ? ', stained' : ''}`,
      }, stained && !filled ? '╱' : '');
      if (editable) box.addEventListener('click', () => setNum(['humanity'], i === h ? i - 1 : i));
      boxes.append(box);
    }
    return el('span', { class: 'row tight' }, boxes,
      el('span', { class: 'stepper', 'aria-label': 'Stains' },
        editable ? el('button', { class: 'icon-btn small', 'aria-label': 'Remove a stain', onclick: () => setNum(['stains'], Math.max(0, st - 1)) }, '−') : null,
        el('span', { class: 'small' }, `${st} stain${st === 1 ? '' : 's'}`),
        editable ? el('button', { class: 'icon-btn small', 'aria-label': 'Add a stain', onclick: () => setNum(['stains'], Math.min(10, st + 1)) }, '+') : null));
  }

  function identity() {
    return section('Identity', el('div', { class: 'id-grid' },
      textField('concept', 'Concept'), textField('predatorType', 'Predator type'), textField('chronicle', 'Chronicle'),
      textField('clan', 'Clan', { list: 'sheet-clans' }), textField('sire', 'Sire'), numField(['generation'], 'Generation', 1, 16, 13),
      textField('ambition', 'Ambition'), textField('desire', 'Desire'), textField('sect', 'Sect'),
      el('datalist', { id: 'sheet-clans' }, CLANS.map((c) => el('option', { value: c })))));
  }

  function attributes() {
    return section('Attributes', el('div', { class: 'trait-cols' }, Object.entries(ATTR_GROUPS).map(([group, keys]) =>
      el('div', { class: 'trait-col' }, el('h4', {}, group), keys.map((k) => {
        const v = int(kit.data.attributes?.[k], 1, 5, 1);
        return el('div', { class: 'trait-row' }, traitName(traitKey.attr(k), cap(k), v), dots(v, 5, { min: 1, label: cap(k), path: ['attributes', k] }));
      })))));
  }

  function skills() {
    const specs = Array.isArray(kit.data.specialties) ? kit.data.specialties : [];
    return section('Skills', el('div', { class: 'trait-cols' }, Object.entries(SKILL_GROUPS).map(([group, names]) =>
      el('div', { class: 'trait-col' }, el('h4', {}, group), names.map((s) => {
        const v = int(kit.data.skills?.[s], 0, 5, 0);
        const mine = specs.filter((x) => String(x.skill).toLowerCase() === s.toLowerCase()).map((x) => x.name);
        return el('div', { class: 'trait-row' },
          el('span', { class: 'trait-label' }, traitName(traitKey.skill(s), s, v), mine.length ? el('span', { class: 'spec' }, mine.join(', ')) : null),
          dots(v, 5, { label: s, path: ['skills', s] }));
      })))));
  }

  function trackers() {
    const surge = surgeDice(kit.data);
    return section('Health, Willpower and the Blood', el('div', { class: 'trackers' },
      el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, 'Health'), damage('health', 'Health')),
      el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, 'Willpower'), damage('willpower', 'Willpower')),
      el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, 'Hunger'), el('span', { class: 'hunger' }, dots(hunger(kit.data), 5, { label: 'Hunger', path: ['hunger'] }))),
      el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, 'Humanity'), humanityTrack()),
      el('div', { class: 'tracker' }, el('span', { class: 'tracker-label' }, 'Blood Potency'), dots(bloodPotency(kit.data), 10, { label: 'Blood Potency', path: ['bloodPotency'] })),
      compact ? el('p', { class: 'muted small' }, surge ? `Blood Surge adds ${surge} ${surge === 1 ? 'die' : 'dice'}.` : 'No Blood Surge at Blood Potency 0.') : null));
  }

  function disciplines() {
    if (compact) {
      const list = Array.isArray(kit.data.disciplines) ? kit.data.disciplines : [];
      return section('Disciplines', list.length ? el('div', { class: 'disc-list' }, list.map((d) => {
        const rating = int(d.rating, 0, 5, 0);
        return el('div', { class: 'disc' },
          el('div', { class: 'trait-row' }, traitName(traitKey.disc(d.name), d.name, rating), dots(rating, 5, { label: d.name, path: null })),
          (d.powers || []).map((p) => el('div', { class: 'power' },
            el('span', {}, p.name, el('span', { class: 'muted small' }, ` ${p.level ? `· ${p.level}` : ''}`)),
            p.pool || int(p.rouse, 0, 5, 0) ? el('button', {
              class: 'btn btn-tiny', type: 'button', title: [p.pool, p.rouse ? `${p.rouse} Rouse check${p.rouse > 1 ? 's' : ''}` : ''].filter(Boolean).join(', '),
              onclick: () => opts.onRollPower?.(p, d),
            }, p.pool ? `🎲 ${p.pool}` : `🩸 Rouse ×${p.rouse}`) : null)));
      })) : el('p', { class: 'muted small' }, 'No disciplines.'));
    }
    return listEditor('disciplines', {
      title: 'Disciplines', empty: 'No disciplines yet.', addLabel: '+ Discipline',
      blank: () => ({ name: '', rating: 1, powers: [] }),
      renderRow: (d, i, save, remove) => {
        d.powers ??= [];
        const powers = el('div', { class: 'powers' });
        const drawPowers = () => powers.replaceChildren(...d.powers.map((p, j) => el('div', { class: 'power-edit' },
          bind(el('input', { value: p.name || '', placeholder: 'Power', 'aria-label': 'Power name' }), p, 'name', save),
          bind(el('input', { type: 'number', min: 1, max: 5, value: p.level || 1, 'aria-label': 'Level', class: 'num' }), p, 'level', save, { number: 10 }),
          bind(el('input', { value: p.pool || '', placeholder: 'Dice pool, e.g. Charisma + Presence', 'aria-label': 'Dice pool' }), p, 'pool', save),
          bind(el('input', { type: 'number', min: 0, max: 5, value: p.rouse ?? 0, 'aria-label': 'Rouse checks', class: 'num', title: 'Rouse checks' }), p, 'rouse', save, { number: 10 }),
          bind(el('textarea', { rows: 1, placeholder: 'Your notes on the power', 'aria-label': 'Notes' }, p.desc || ''), p, 'desc', save),
          removeBtn(() => { d.powers.splice(j, 1); save(); drawPowers(); }, 'power'))));
        drawPowers();
        const rating = el('span', { class: 'dots-holder' });
        const drawRating = () => rating.replaceChildren(ratingDots(d.rating, (n) => { d.rating = n; save(); drawRating(); }, d.name || 'Discipline'));
        drawRating();
        return el('div', { class: 'disc-edit' },
          el('div', { class: 'row' },
            bind(el('input', { value: d.name || '', placeholder: 'Discipline', list: 'sheet-disciplines', 'aria-label': 'Discipline name' }), d, 'name', save),
            rating, removeBtn(remove, d.name || 'discipline')),
          d.powers.length ? el('div', { class: 'power-legend small muted' }, el('span', {}, 'Power'), el('span', {}, 'Level'), el('span', {}, 'Dice pool'), el('span', {}, 'Rouse'), el('span', {}, 'Notes')) : null,
          powers,
          editable ? el('button', { class: 'link-btn small', type: 'button', onclick: () => { d.powers.push({ name: '', level: 1, desc: '' }); save(); drawPowers(); } }, '+ Power') : null,
          i === 0 ? el('datalist', { id: 'sheet-disciplines' }, DISCIPLINES.map((x) => el('option', { value: x }))) : null);
      },
    });
  }

  function specialties() {
    return listEditor('specialties', {
      title: 'Specialties', empty: 'No specialties yet.', addLabel: '+ Specialty',
      blank: () => ({ skill: 'Athletics', name: '' }),
      renderRow: (sp, i, save, remove) => {
        const skillSel = el('select', { 'aria-label': 'Skill' }, SKILLS.map((s) => el('option', { value: s, selected: s === sp.skill }, s)));
        return el('div', { class: 'row' }, bind(skillSel, sp, 'skill', save),
          bind(el('input', { value: sp.name || '', placeholder: 'Specialty', 'aria-label': 'Specialty' }), sp, 'name', save),
          removeBtn(remove, 'specialty'));
      },
    });
  }

  function advantages() {
    return listEditor('advantages', {
      title: 'Advantages and flaws', empty: 'No merits, backgrounds or flaws yet.', addLabel: '+ Advantage or flaw',
      blank: () => ({ name: '', dots: 1, flaw: false, desc: '' }),
      renderRow: (a, i, save, remove) => {
        const holder = el('span', { class: 'dots-holder' });
        const drawDots = () => holder.replaceChildren(ratingDots(a.dots, (n) => { a.dots = n; save(); drawDots(); }, a.name || 'Dots'));
        drawDots();
        return el('div', { class: 'row adv-edit' },
          bind(el('input', { value: a.name || '', placeholder: 'Name', 'aria-label': 'Name' }), a, 'name', save),
          holder,
          el('label', { class: 'check small' }, bind(el('input', { type: 'checkbox', checked: !!a.flaw }), a, 'flaw', save), 'flaw'),
          bind(el('input', { value: a.desc || '', placeholder: 'Note', 'aria-label': 'Note' }), a, 'desc', save),
          removeBtn(remove, a.name || 'advantage'));
      },
    });
  }

  function convictions() {
    // MundusMaker pairs convictions[i] with touchstones[i]; edit them side by side.
    const part = kit.part;
    const conv = copyList(kit.data.convictions), touch = copyList(kit.data.touchstones);
    const rowsCount = Math.max(conv.length, touch.length);
    const pairs = Array.from({ length: rowsCount }, (_, i) => ({ conviction: conv[i] || '', name: touch[i]?.name || '', desc: touch[i]?.desc || '' }));
    const save = () => {
      const kept = pairs.filter((p) => p.conviction || p.name || p.desc);
      write(['convictions'], kept.map((p) => p.conviction), 900, part);
      write(['touchstones'], kept.map((p) => ({ name: p.name, conviction: p.conviction, desc: p.desc })), 900, part);
    };
    const body = el('div', { class: 'list-edit' });
    const drawPairs = () => body.replaceChildren(...(pairs.length ? pairs.map((p, i) => el('div', { class: 'row pair-edit' },
      bind(el('input', { value: p.conviction, placeholder: 'Conviction', 'aria-label': 'Conviction' }), p, 'conviction', save),
      bind(el('input', { value: p.name, placeholder: 'Touchstone', 'aria-label': 'Touchstone' }), p, 'name', save),
      bind(el('input', { value: p.desc, placeholder: 'Who they are to you', 'aria-label': 'Touchstone note' }), p, 'desc', save),
      removeBtn(() => { pairs.splice(i, 1); save(); drawPairs(); }, 'conviction')))
      : [el('p', { class: 'muted small' }, 'No convictions or touchstones yet.')]));
    drawPairs();
    return section('Convictions and touchstones', body,
      editable ? el('button', { class: 'link-btn', type: 'button', onclick: () => { pairs.push({ conviction: '', name: '', desc: '' }); drawPairs(); } }, '+ Conviction') : null, 'convictions touchstones');
  }

  function experience() {
    const left = el('strong');
    const count = () => { left.textContent = `${Math.max(0, int(kit.data.xp?.total, 0, 100000, 0) - int(kit.data.xp?.spent, 0, 100000, 0))} XP to spend`; };
    count();
    const ledger = Array.isArray(kit.data.xp?.ledger) ? kit.data.xp.ledger.slice(-5).reverse() : [];
    return section('Experience', el('div', { class: 'stack-tight' },
      el('div', { class: 'row' },
        numField(['xp', 'total'], 'Total', 0, 100000, 0, count),
        numField(['xp', 'spent'], 'Spent', 0, 100000, 0, count),
        left),
      ledger.length ? el('ul', { class: 'ledger' }, ledger.map((e) => el('li', { class: 'small muted' }, `${e.label || ''}${e.cost ? `, ${e.cost} XP` : ''}`))) : null));
  }

  let moreOpen = false;
  function more() {
    return el('details', { class: 'sheet-section', open: moreOpen, ontoggle: (e) => { moreOpen = e.target.open; } }, el('summary', {}, 'Blood, bane and history'),
      el('div', { class: 'id-grid' },
        textField('bloodSurge', 'Blood Surge', { placeholder: `Add ${Math.ceil(bloodPotency(kit.data) / 2)} dice (from Blood Potency)` }),
        textField('mendAmount', 'Mend amount'), textField('powerBonus', 'Power bonus'),
        textField('rouseReroll', 'Rouse re-roll'), textField('feedingPenalty', 'Feeding penalty'), textField('baneSeverity', 'Bane severity'),
        textField('resonance', 'Resonance'), textField('bane', 'Clan bane', { wide: true }),
        textField('tenets', 'Chronicle tenets', { multiline: true, wide: true }),
        textField('trueAge', 'True age'), textField('apparentAge', 'Apparent age'), textField('dateOfBirth', 'Date of birth'),
        textField('dateOfDeath', 'Date of death'), textField('appearance', 'Appearance', { multiline: true, wide: true }),
        textField('features', 'Distinguishing features', { wide: true }), textField('history', 'History', { multiline: true, wide: true })));
  }

  function rituals() {
    if (!Array.isArray(kit.data.rituals) || !kit.data.rituals.length) {
      if (!editable) return null;
    }
    return listEditor('rituals', {
      title: 'Rituals and formulae', empty: 'None.', addLabel: '+ Ritual',
      blank: () => ({ name: '', level: 1, desc: '' }),
      renderRow: (r, i, save, remove) => el('div', { class: 'row' },
        bind(el('input', { value: r.name || '', placeholder: 'Ritual', 'aria-label': 'Ritual' }), r, 'name', save),
        bind(el('input', { type: 'number', min: 1, max: 5, value: r.level || 1, class: 'num', 'aria-label': 'Level' }), r, 'level', save, { number: 10 }),
        bind(el('input', { value: r.desc || '', placeholder: 'Notes', 'aria-label': 'Notes' }), r, 'desc', save),
        removeBtn(remove, 'ritual')),
    });
  }

  const notes = () => section('Notes', textField('notes', 'Anything else worth remembering', { multiline: true, wide: true }));

  return compact ? [trackers, attributes, skills, disciplines]
    : [identity, attributes, skills, specialties, trackers, disciplines, rituals, advantages, convictions, experience, notes, more];
}
