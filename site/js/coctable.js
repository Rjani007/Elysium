// Call of Cthulhu at the table: the dice tray, an NPC's quick rolls, and pushing a roll or
// spending Luck in the feed. views/table.js owns the page, the data and the connection, and
// describes what it passes in as `ctx`.

import { call } from './supa.js';
import { confirmDialog, el, fail, ifChanged, patchChildren, toast } from './util.js';
import { clamp, fill, say, trayControls } from './tray.js';
import { investigatorCard, luckOffer } from './cocdice.js';
import { DIFFICULTIES, canImprove, damageBonus, damages, fifth, half, isFormula, luck as luckOf, sanity as sanityOf, traitInfo, traitKey } from './coc.js';

const MODES = [['check', 'Check', 'A skill, a characteristic, Luck, or any number to roll against'],
  ['sanity', 'Sanity', 'A Sanity roll and its loss'],
  ['dice', 'Damage & dice', 'Damage, or any other dice'],
  ['improve', 'Development', 'Between sessions: an improvement check for every marked skill']];
const DAMAGE = [['roll', 'As rolled'], ['max', 'Extreme success'], ['impale', 'Extreme, impaling']];
const LOSSES = ['0/1', '0/1D3', '0/1D6', '1/1D6', '1/1D8', '1D6/1D20'];

export function investigatorTable(ctx) {
  const { tableId, tray, isST, character, npc: activeNpc, secret, namedHere, showTab, withDice, addRoll } = ctx;
  const t = { mode: 'check', trait: null, value: 50, bonus: 0, difficulty: 1, loss: '', formula: '', damage: 'roll', luckToo: false, private: false, label: '', showName: false };

  const reset = () => Object.assign(t, { mode: 'check', trait: null, bonus: 0, difficulty: 1, damage: 'roll', label: '', showName: false });
  // an NPC and the Keeper have neither Sanity to lose nor skills to improve
  const mode = () => (!character() && (t.mode === 'sanity' || t.mode === 'improve') ? 'check' : t.mode);
  const picked = () => { const c = character(); return c && t.trait ? traitInfo(c.data, t.trait) : null; };

  function pick(key) {
    if (key === traitKey.sanity) { t.mode = mode() === 'sanity' ? 'check' : 'sanity'; t.trait = null; } else {
      t.trait = t.trait === key && mode() === 'check' ? null : key;
      t.mode = 'check';
    }
    ctx.sheet()?.redraw();
    draw();
  }
  function loadDamage(name, formula) {
    Object.assign(t, { mode: 'dice', formula, label: `${name}: damage`, damage: 'roll' });
    ctx.sheet()?.redraw();
    draw();
    showTab('feed');
  }

  // ---------- the tray ----------

  const { numberBox, checkBox, diceStepper, labelBox } = trayControls(() => draw());

  const tabs = el('div', { class: 'tray-modes', role: 'group', 'aria-label': 'What to roll' }, MODES.map(([key, name, title]) => el('button', {
    class: 'btn btn-small', type: 'button', title, dataset: { mode: key },
    onclick: () => { t.mode = key; ctx.sheet()?.redraw(); draw(); },
  }, name)));

  const freeText = el('span', { class: 'small' });
  const freeValue = numberBox('Number to roll against', 1, 999, {}, (v) => { t.value = clamp(v, 0, 999); });
  const freeRoll = el('label', { class: 'free-pool' }, freeText, freeValue);
  const checkRow = el('div', { class: 'tray-pool' });
  const drawTrait = ifChanged(() => [!!character(), t.trait, picked()], () => {
    const info = picked();
    say(freeText, character() ? 'Pick a skill on your sheet, or roll against' : 'Roll against');
    patchChildren(checkRow, [info ? el('button', { class: 'chip chip-trait', onclick: () => pick(t.trait), title: 'Remove' },
      `${info.name} ${info.value}`, el('span', { class: 'chip-more' }, `${half(info.value)}/${fifth(info.value)}`), el('span', { class: 'chip-x' }, '✕')) : freeRoll]);
  });

  const bonus = diceStepper((by) => { t.bonus = clamp(t.bonus + by, -2, 2); });
  const difficulty = el('select', { 'aria-label': 'Difficulty', onchange: () => { t.difficulty = Number(difficulty.value); draw(); } },
    DIFFICULTIES.map(([n, name]) => el('option', { value: n }, name)));

  const loss = el('input', {
    class: 'dice-text', placeholder: '1/1D6', maxlength: 40, 'aria-label': 'Sanity loss: on a success / on a failure', list: 'sanity-losses',
    oninput: () => { t.loss = loss.value; draw(); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); roll(); } },
  });
  const sanityRow = el('div', { class: 'tray-pool' }, el('label', { class: 'free-pool' }, el('span', { class: 'small' }, 'Loses'), loss,
    el('span', { class: 'small muted' }, 'on a success / on a failure')), el('datalist', { id: 'sanity-losses' }, LOSSES.map((x) => el('option', { value: x }))));

  const formula = el('input', {
    class: 'dice-text', placeholder: '1D6+1', maxlength: 60, 'aria-label': 'Dice to roll',
    oninput: () => { t.formula = formula.value; draw(); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); roll(); } },
  });
  const quickDice = ['1D3', '1D4', '1D6', '1D8', '1D10', '1D20', '1D100'].map((x) => el('button', { class: 'btn btn-tiny', type: 'button', onclick: () => { t.formula = x; draw(); } }, x));
  const bonusNote = el('span', { class: 'small muted' });
  const diceRow = el('div', { class: 'tray-pool' }, formula, bonusNote, quickDice);
  const damage = el('select', { 'aria-label': 'Damage', title: 'An Extreme success does maximum damage. With an impaling weapon, the weapon dice are rolled again and added.', onchange: () => { t.damage = damage.value; draw(); } },
    DAMAGE.map(([key, name]) => el('option', { value: key }, name)));

  const improveText = el('span', { class: 'small' });
  const improveRow = el('div', { class: 'tray-pool' }, improveText);
  const luckToo = checkBox('A roll to regain Luck, for tables that play with spending it', (on) => { t.luckToo = on; });

  const priv = checkBox(isST ? 'Only Keepers see it' : 'Only you and the Keepers see it', (on) => { t.private = on; });
  const showName = checkBox("Players see the name on this roll. The NPC's card stays hidden.", (on) => { t.showName = on; });
  const rollLabel = labelBox(() => t.label, (v) => { t.label = v; }, () => roll());
  const rollBtn = el('button', { class: 'btn btn-primary btn-roll', onclick: () => roll() });
  tray.append(tabs, checkRow, sanityRow, diceRow, improveRow,
    el('div', { class: 'row wrap tray-options' }, bonus.node, difficulty, damage, luckToo.node, priv.node, showName.node),
    el('div', { class: 'row tray-go' }, rollLabel.node, rollBtn));

  const ticked = (c) => (Array.isArray(c?.data.skills) ? c.data.skills : []).filter((s) => s?.improve && canImprove(s.name)).map((s) => s.name);

  function draw() {
    const c = character(), npc = activeNpc(), now = mode();
    if (t.trait && !picked()) t.trait = null; // someone else's, or no longer on the sheet
    for (const b of tabs.children) {
      const key = b.dataset.mode;
      b.hidden = !c && (key === 'sanity' || key === 'improve');
      b.classList.toggle('on', key === now);
      b.setAttribute('aria-pressed', String(key === now));
    }
    drawTrait();
    fill(freeValue, t.value);
    checkRow.hidden = bonus.node.hidden = difficulty.hidden = now !== 'check';
    bonus.show(t.bonus ? `${Math.abs(t.bonus)} ${t.bonus > 0 ? 'bonus' : 'penalty'}` : 'No bonus');
    difficulty.value = t.difficulty;
    sanityRow.hidden = now !== 'sanity';
    fill(loss, t.loss);
    diceRow.hidden = damage.hidden = now !== 'dice';
    fill(formula, t.formula);
    say(bonusNote, c && /db/i.test(t.formula) ? `DB is ${damageBonus(c.data)}` : '');
    damage.value = t.damage;
    improveRow.hidden = luckToo.node.hidden = now !== 'improve';
    const marked = ticked(c);
    say(improveText, marked.length ? `Marked: ${marked.join(', ')}.` : 'No skill is marked yet. A success marks one, or you can tick it on the sheet.');
    luckToo.show(t.luckToo, 'Regain Luck too');
    priv.show(t.private, '🔒 Private');
    showName.show(t.showName, npc ? `Show the name "${npc.name}"` : '');
    showName.node.hidden = !npc || namedHere(npc);
    rollLabel.show();
    rollLabel.node.hidden = now === 'improve';
    const info = picked();
    say(rollBtn, now === 'sanity' ? `Roll Sanity ${sanityOf(c.data)}` : now === 'dice' ? `Roll ${t.formula.trim() || 'dice'}`
      : now === 'improve' ? `Roll ${marked.length + (t.luckToo ? 1 : 0)} check${marked.length + (t.luckToo ? 1 : 0) === 1 ? '' : 's'}`
      : `Roll ${info ? info.name : `against ${t.value}`}`);
    rollBtn.disabled = now === 'improve' && !marked.length && !t.luckToo;
    ctx.ready((now === 'check' && info) || now === 'sanity' ? rollBtn.textContent : null);
  }

  // ---------- rolling ----------

  function roll() {
    return withDice(async () => {
      const c = character(), npc = activeNpc(), now = mode();
      const said = t.label, label = said.trim() || null;
      const as = npc && t.showName && !namedHere(npc) ? npc.name : null;
      const who = { p_table: tableId, p_character: c?.id ?? null, p_private: t.private };
      if (now === 'improve') {
        const names = ticked(c);
        if (!await confirmDialog(`Roll the development phase for ${c.name}? ${names.length ? `${names.join(', ')} may improve, and the marks are cleared.` : 'No skill is marked, so this only rolls for Luck.'}`, { ok: 'Roll it', title: 'Development phase' })) return;
        addRoll(await call('development_phase', { ...who, p_luck: t.luckToo }));
      } else if (now === 'sanity') {
        if (!t.loss.trim()) { toast('Write the Sanity loss like 1/1D6: on a success / on a failure.'); loss.focus(); return; }
        addRoll(await call('sanity_check', { ...who, p_loss: t.loss, p_label: label }));
      } else if (now === 'dice') {
        if (!isFormula(t.formula)) { toast('Write the dice like 1D6+1 or 1D8+DB.'); formula.focus(); return; }
        addRoll(await call('roll_dice', { ...who, p_formula: t.formula, p_npc: npc?.id ?? null, p_label: label, p_mode: t.damage, p_as: as }));
        t.damage = 'roll';
      } else {
        const info = picked();
        const against = info?.trait ? { p_trait: info.trait } : { p_value: info?.value ?? (Number(t.value) || 1) };
        addRoll(await call('roll_check', { ...who, ...against, p_bonus: t.bonus, p_difficulty: t.difficulty, p_label: label ?? info?.label ?? null, p_npc: npc?.id ?? null, p_as: as }));
        Object.assign(t, { bonus: 0, difficulty: 1 });
      }
      if (t.label === said) t.label = ''; // unless the next one is being typed already
      draw();
    });
  }

  // what the roller of a check has left to spend, if this browser knows their sheet
  const luckLeft = (r) => { const c = r.character_id && ctx.held(r.character_id); return c ? luckOf(c.data) : null; };

  return {
    reset, draw, roll,
    /** What the rolling sheet does when something on it is clicked. */
    sheet: {
      isPicked: (key) => (key === traitKey.sanity ? mode() === 'sanity' : mode() === 'check' && t.trait === key),
      onPick: pick,
      onDamage: (weapon, f) => loadDamage(weapon.name, f),
    },

    /** What only Keepers see on an NPC's card: its quick rolls as buttons. */
    npc(npc) {
      const { pools = [] } = secret(npc);
      return pools.length ? el('div', { class: 'stack-tight' }, pools.map((p) => el('div', { class: 'row wrap tight' },
        p.value ? el('button', {
          class: 'btn btn-small', onclick: () => { Object.assign(t, { mode: 'check', trait: null, value: p.value, label: p.label }); draw(); showTab('feed'); },
        }, `${p.label} ${p.value}`) : null,
        damages(p).map((f) => el('button', { class: 'btn btn-small', title: 'Damage', onclick: () => loadDamage(p.label, f) }, `🎲 ${f}`)))))
        : el('p', { class: 'muted small' }, 'Add quick rolls to this NPC to make them in one click.');
    },

    /** Whatever a roll's card shows besides the roll itself. */
    cardState: (r) => r.user_id === ctx.me && luckOffer(r, luckLeft(r)),
    card: (r, shared) => investigatorCard(r, {
      ...shared, luck: luckLeft(r),
      async onPush(old) {
        if (!await confirmDialog("Tell the Keeper what your investigator does differently. You can't push it again or spend Luck on it.", { ok: 'Push it', title: `Push ${old.label}?` })) return;
        withDice(async () => {
          const again = await call('push_check', { p_roll: old.id });
          ctx.superseded(old);
          addRoll(again);
        });
      },
      onLuck: (old, offer) => withDice(async () => { addRoll(await call('spend_luck', { p_roll: old.id, p_level: offer.level }), false); }),
      onDifficulty: (old, d) => call('set_roll_difficulty', { p_roll: old.id, p_difficulty: d }).then((x) => addRoll(x, false)).catch(fail),
    }),
  };
}
