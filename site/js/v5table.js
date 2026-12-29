// Vampire at the table: the dice tray, an NPC's quick pools, and Willpower re-rolls in the
// feed. views/table.js owns the page, the data and the connection; what it lends (`ctx`) is
// described there.

import { call } from './supa.js';
import { confirmDialog, el, fail, ifChanged, patchChildren, toast } from './util.js';
import { clamp, fill, say, trayControls } from './tray.js';
import { rollCard } from './v5dice.js';
import {
  ATTRIBUTES, SKILLS, DISCIPLINES, poolPreview, specialtiesFor, surgeDice, traitInfo, traitKey, hunger as hungerOf,
} from './v5.js';

export function vampireTable(ctx) {
  const { tableId, tray, isST, character, npc: activeNpc, secret, namedHere, showTab, withDice, addRoll } = ctx;
  const s = {
    tray: { traits: [], modifier: 0, specialty: '', surge: false, difficulty: '', private: false, label: '', pool: 2, hunger: 0, rouseFirst: 0, showName: false },
    reroll: null, // { rollId, selected }: the dice picked for a Willpower re-roll
  };

  function reset() {
    s.tray = { ...s.tray, traits: [], modifier: 0, specialty: '', surge: false, label: '', rouseFirst: 0, showName: false };
  }
  function togglePick(key) {
    const t = s.tray.traits;
    if (t.includes(key)) t.splice(t.indexOf(key), 1);
    else { if (t.length >= 3) t.shift(); t.push(key); }
    if (!skillSpecialties().includes(s.tray.specialty)) s.tray.specialty = '';
    ctx.sheet()?.redraw();
    draw();
  }
  // the tray lists "Skill: Specialty"; the roll records just the specialty
  const specialtyName = (x) => (x ? x.split(': ').slice(1).join(': ') || x : null);
  function skillSpecialties() {
    const c = character();
    if (!c) return [];
    return s.tray.traits.filter((k) => k.startsWith('skill:')).flatMap((k) => specialtiesFor(c.data, k.slice(6)).map((n) => `${k.slice(6)}: ${n}`));
  }

  // "Charisma + Presence" -> trait keys; null if any part isn't on the sheet's vocabulary
  function parsePool(text) {
    const words = String(text || '').split(/\bvs\.?\b|versus/i)[0].split(/\+|,|\band\b/i).map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (!words.length || words.length > 3) return null;
    const keys = words.map((w) => {
      if (ATTRIBUTES.includes(w)) return traitKey.attr(w);
      const sk = SKILLS.find((x) => x.toLowerCase() === w);
      if (sk) return traitKey.skill(sk);
      const disc = DISCIPLINES.find((x) => x.toLowerCase() === w);
      return disc ? traitKey.disc(disc) : null;
    });
    return keys.every(Boolean) ? keys : null;
  }
  function loadPower(p) {
    const keys = parsePool(p.pool);
    s.tray = { ...s.tray, traits: keys || [], label: p.name, rouseFirst: Math.max(0, Math.min(5, Number(p.rouse) || 0)), specialty: '', surge: false };
    if (p.pool && !keys) toast(`Pick the traits for "${p.pool}" on the sheet.`);
    ctx.sheet()?.redraw();
    draw();
    showTab('feed');
  }

  // ---------- the tray ----------

  const { numberBox, checkBox, diceStepper, labelBox } = trayControls(() => draw());

  const freeText = el('span', { class: 'small' });
  const freeDice = numberBox('Number of dice', 1, 30, {}, (v) => { s.tray.pool = clamp(v, 0, 30); });
  const freePool = el('label', { class: 'free-pool' }, freeText, freeDice, el('span', { class: 'small' }, 'dice'));
  const clearPool = el('button', { class: 'link-btn small', onclick: () => { Object.assign(s.tray, { traits: [], specialty: '', surge: false }); ctx.sheet()?.redraw(); draw(); } }, 'clear');
  const poolRow = el('div', { class: 'tray-pool' });
  const drawPool = ifChanged(() => {
    const c = character();
    return [!!c, c && s.tray.traits.map((k) => [k, traitInfo(c.data, k)])];
  }, () => {
    const c = character();
    say(freeText, c ? 'Pick traits on your sheet, or roll' : 'Roll');
    patchChildren(poolRow, c && s.tray.traits.length ? [
      s.tray.traits.map((k) => {
        const info = traitInfo(c.data, k);
        return el('button', { class: 'chip chip-trait', onclick: () => togglePick(k), title: 'Remove' }, `${info.name} ${info.value}`, el('span', { class: 'chip-x' }, '✕'));
      }), clearPool,
    ] : [freePool]);
  });

  const modifier = diceStepper((by) => { s.tray.modifier = clamp(s.tray.modifier + by, -10, 10); });
  const specialty = el('select', { 'aria-label': 'Specialty', onchange: () => { s.tray.specialty = specialty.value; draw(); } });
  const drawSpecialties = ifChanged(skillSpecialties, () => {
    const specs = skillSpecialties();
    specialty.replaceChildren(el('option', { value: '' }, 'No specialty'), ...specs.map((x) => el('option', { value: x }, `+1 ${x}`)));
    specialty.hidden = !specs.length;
  });
  const surge = checkBox('Make a Rouse check, then add dice', (on) => { s.tray.surge = on; });
  const hungerDice = numberBox('Hunger dice', 0, 5, {}, (v) => { s.tray.hunger = clamp(v, 0, 5); });
  const hungerField = el('label', { class: 'small inline-field' }, 'Hunger', hungerDice);
  const difficulty = numberBox('Difficulty, if you know it', 1, 15, { placeholder: '–' }, (v) => { s.tray.difficulty = v; });
  const priv = checkBox(isST ? 'Only storytellers see it' : 'Only you and the storytellers see it', (on) => { s.tray.private = on; });
  const showName = checkBox("Players see the name on this roll. The NPC's card stays hidden.", (on) => { s.tray.showName = on; });
  const rouseFirst = checkBox(null, () => { s.tray.rouseFirst = 0; });
  const rollLabel = labelBox(() => s.tray.label, (v) => { s.tray.label = v; }, () => roll());
  const rollBtn = el('button', { class: 'btn btn-primary btn-roll', onclick: () => roll() });
  const quick = el('div', { class: 'row wrap quick' },
    el('button', { class: 'btn btn-small', onclick: () => rouse(), title: 'One die: 6 or more and Hunger stays' }, '🩸 Rouse'),
    el('button', { class: 'btn btn-small', onclick: () => tracker('willpower'), title: 'Your undamaged Willpower' }, 'Willpower'),
    el('button', { class: 'btn btn-small', onclick: () => tracker('frenzy'), title: 'Willpower plus a third of Humanity' }, 'Resist frenzy'),
    el('button', { class: 'btn btn-small', onclick: () => remorse(), title: 'At the end of a session with Stains' }, 'Remorse'));
  tray.append(poolRow,
    el('div', { class: 'row wrap tray-options' }, modifier.node, specialty, surge.node, hungerField,
      el('label', { class: 'small inline-field' }, 'Difficulty', difficulty), priv.node, showName.node, rouseFirst.node),
    el('div', { class: 'row tray-go' }, rollLabel.node, rollBtn),
    quick);

  function draw() {
    const c = character();
    const npc = activeNpc();
    const t = s.tray;
    const usingTraits = !!c && t.traits.length > 0;
    const preview = usingTraits
      ? poolPreview(c.data, { traits: t.traits, modifier: t.modifier, specialty: t.specialty, surge: t.surge })
      : { pool: Math.max(1, Math.min(30, Number(t.pool) + Number(t.modifier) + (t.specialty ? 1 : 0))), hunger: c ? Math.min(hungerOf(c.data), Number(t.pool) || 1) : npc ? (secret(npc).hunger ?? 0) : Number(t.hunger) || 0 };
    const hungry = Math.min(preview.hunger, preview.pool);

    drawPool();
    fill(freeDice, t.pool);
    modifier.show(t.modifier > 0 ? `+${t.modifier}` : String(t.modifier));
    drawSpecialties();
    specialty.value = t.specialty;
    const surgeN = c ? surgeDice(c.data) : 0;
    surge.show(t.surge, `Blood Surge +${surgeN}`);
    surge.node.hidden = !(usingTraits && surgeN > 0 && t.traits.some((k) => k.startsWith('attr:')));
    fill(hungerDice, t.hunger);
    hungerField.hidden = !!(c || npc);
    fill(difficulty, t.difficulty);
    priv.show(t.private, '🔒 Private');
    showName.show(t.showName, npc ? `Show the name "${npc.name}"` : '');
    showName.node.hidden = !npc || namedHere(npc);
    rouseFirst.show(!!t.rouseFirst, `🩸 ${t.rouseFirst} Rouse check${t.rouseFirst > 1 ? 's' : ''} first`);
    rouseFirst.node.hidden = !c || !t.rouseFirst;
    rollLabel.show();
    rollBtn.replaceChildren(el('span', {}, `Roll ${preview.pool}`), hungry ? el('span', { class: 'roll-hunger' }, ` (${hungry} Hunger)`) : '');
    quick.hidden = !c;
    ctx.ready(usingTraits ? rollBtn.textContent : null);
  }

  // ---------- rolling ----------

  function roll() {
    return withDice(async () => {
      const c = character();
      const npc = activeNpc();
      const t = s.tray;
      const said = t.label;
      const common = { p_table: tableId, p_private: t.private, p_label: t.label.trim() || null, p_difficulty: t.difficulty ? Number(t.difficulty) : null };
      if (c && t.rouseFirst) {
        for (let i = 0; i < t.rouseFirst; i++) {
          addRoll(await call('rouse_check', { p_table: tableId, p_character: c.id, p_label: `Rouse check: ${t.label || 'power'}`, p_private: t.private }));
        }
      }
      let r;
      if (c && t.traits.length) {
        r = await call('roll_pool', { ...common, p_character: c.id, p_traits: t.traits, p_modifier: t.modifier, p_specialty: specialtyName(t.specialty), p_surge: t.surge });
      } else if (c) {
        r = await call('roll_pool', { ...common, p_character: c.id, p_pool: Number(t.pool) || 1, p_modifier: t.modifier, p_specialty: specialtyName(t.specialty) });
      } else if (npc) {
        r = await call('roll_pool', { ...common, p_npc: npc.id, p_pool: Number(t.pool) || 1, p_modifier: t.modifier, p_as: t.showName && !namedHere(npc) ? npc.name : null });
      } else {
        r = await call('roll_pool', { ...common, p_pool: Number(t.pool) || 1, p_modifier: t.modifier, p_hunger: Number(t.hunger) || 0 });
      }
      addRoll(r);
      t.rouseFirst = 0;
      t.surge = false;
      if (t.label === said) t.label = ''; // unless the next one is being typed already
      draw();
    });
  }
  const rouse = () => withDice(async () => {
    const c = character();
    if (hungerOf(c.data) >= 5) {
      if (!await confirmDialog('At Hunger 5 the Blood can\'t be roused on purpose. Is something forcing this check?', { ok: 'Yes, roll it', title: 'Hunger 5' })) return;
      addRoll(await call('rouse_check', { p_table: tableId, p_character: c.id, p_forced: true, p_private: s.tray.private }));
      return;
    }
    addRoll(await call('rouse_check', { p_table: tableId, p_character: c.id, p_label: s.tray.label.trim() || null, p_private: s.tray.private }));
  });
  const tracker = (which) => withDice(async () => {
    const c = character();
    addRoll(await call('tracker_roll', { p_table: tableId, p_character: c.id, p_tracker: which, p_difficulty: s.tray.difficulty ? Number(s.tray.difficulty) : null, p_private: s.tray.private }));
  });
  const remorse = () => withDice(async () => {
    const c = character();
    if (!await confirmDialog(`Make a Remorse check for ${c.name}? It clears every Stain, and on a failure costs a dot of Humanity.`, { ok: 'Roll Remorse' })) return;
    addRoll(await call('remorse_check', { p_table: tableId, p_character: c.id, p_private: s.tray.private }));
  });

  return {
    reset, draw, roll,
    /** What the rolling sheet does when something on it is clicked. */
    sheet: { isPicked: (key) => s.tray.traits.includes(key), onPick: togglePick, onRollPower: loadPower },

    /** What only storytellers see on an NPC's card: its Hunger, and its quick pools as buttons. */
    npc(npc) {
      const { hunger = 0, pools = [] } = secret(npc);
      return [
        el('p', { class: 'small' }, `🔒 Hunger ${hunger}`),
        pools.length ? el('div', { class: 'row wrap' }, pools.map((p) => el('button', {
          class: 'btn btn-small', onclick: () => { s.tray = { ...s.tray, traits: [], pool: p.dice, label: p.label, hunger }; draw(); showTab('feed'); },
        }, `${p.label} ${p.dice}`))) : el('p', { class: 'muted small' }, 'Add quick dice pools to this NPC to roll them in one click.'),
      ];
    },

    /** Whatever a roll's card shows besides the roll itself. */
    cardState: (r) => s.reroll?.rollId === r.id && [...s.reroll.selected],
    card: (r, shared) => rollCard(r, {
      ...shared,
      rerollFor: s.reroll?.rollId, rerollSelection: s.reroll?.selected,
      onStartReroll: (roll) => { s.reroll = { rollId: roll.id, selected: new Set() }; ctx.drawFeed(); },
      onToggleDie: (roll, i) => {
        const sel = s.reroll.selected;
        if (sel.has(i)) sel.delete(i); else if (sel.size < 3) sel.add(i);
        ctx.drawFeed();
      },
      onCancelReroll: () => { s.reroll = null; ctx.drawFeed(); },
      onConfirmReroll: (roll) => {
        const dice = [...s.reroll.selected];
        withDice(async () => {
          const again = await call('willpower_reroll', { p_roll: roll.id, p_dice: dice });
          s.reroll = null;
          ctx.superseded(roll);
          addRoll(again);
        });
      },
      onDifficulty: (roll, d) => call('set_roll_difficulty', { p_roll: roll.id, p_difficulty: d }).then((x) => addRoll(x, false)).catch(fail),
    }),
  };
}
