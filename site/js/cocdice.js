// Call of Cthulhu rolls in the feed: percentile checks with their level of success, damage and
// other dice, Sanity rolls, and development phases.
import { el } from './util.js';
import { rollFrame } from './dice.js';
import { DIFFICULTIES, OUTCOMES, fifth, half, needed } from './coc.js';

const LEVELS = [null, 'Regular', 'Hard', 'Extreme', 'critical'];

const die = (text, label, cls = '') => el('span', { class: `die ${cls}`, 'aria-label': label }, el('span', { class: 'die-face' }, text));

/** The tens dice (more than one with bonus or penalty dice, the one that counts highlighted), the units die and the result. */
function hundred({ tens = [], units = 0, result, luck = 0 }) {
  const rolled = Number(result) + Number(luck);
  const counts = tens.findIndex((t) => (t * 10 + units || 100) === rolled);
  return el('div', { class: 'dice-row' },
    tens.map((t, i) => die(t ? String(t * 10) : '00', `Tens die ${t * 10}${i === counts ? '' : ' (not used)'}`, i === counts ? 'die-tens' : 'die-tens die-unused')),
    die(String(units), `Units die ${units}`, 'die-units'),
    el('span', { class: 'd100' }, String(rolled)));
}

const verdict = ({ text, tone }, count, ...notes) => el('div', { class: `verdict tone-${tone}` },
  el('strong', {}, text), count ? el('span', { class: 'count' }, count) : null,
  notes.filter(Boolean).map((n) => el('span', { class: 'effect' }, n)));

function checkVerdict(roll) {
  const { luck = 0, result } = roll.detail;
  const passed = roll.successes >= roll.difficulty;
  const asked = DIFFICULTIES[roll.difficulty - 1][1];
  const under = needed(roll.pool, roll.difficulty);
  // a success below the difficulty that was asked for is a failure
  const o = passed || !roll.successes ? OUTCOMES[roll.outcome] : { text: 'Failure', tone: 'dim' };
  return verdict(o ?? { text: roll.outcome, tone: 'plain' }, null,
    roll.outcome === 'critical' || roll.outcome === 'fumble' ? '' : `needed ${under} or less${roll.difficulty > 1 ? ` (${asked})` : ''}`,
    !passed && roll.successes ? `only a ${LEVELS[roll.successes]} success` : '',
    luck ? `${luck} Luck spent: counts as ${result}` : '',
    roll.effect);
}

/**
 * What Luck would buy: the level that was asked for, or the next one up when that is reached.
 * null when there is nothing left to buy, or not enough Luck.
 */
export function luckOffer(roll, luck) {
  if (roll.kind !== 'check' || roll.rerolled || roll.outcome === 'fumble' || roll.detail.trait === 'luck' || luck == null) return null;
  const level = Math.max(roll.difficulty, roll.successes + 1);
  if (level > 3) return null;
  const goal = needed(roll.pool, level), cost = roll.detail.result - goal;
  return goal >= 1 && cost >= 1 && cost <= luck ? { level, cost } : null;
}
const COMBAT = /^(fighting|firearms)($|\s*\()|^dodge$/i;
export const canPush = (roll) => roll.kind === 'check' && !roll.rerolled && roll.successes < roll.difficulty
  && roll.outcome !== 'fumble' && roll.detail.trait !== 'luck' && !roll.detail.luck && !COMBAT.test(roll.detail.skill ?? '');

function checkCard(roll, opts) {
  const { bonus = 0, skill, ticked } = roll.detail;
  const [trait = {}] = roll.parts || [];
  const dice = Math.abs(bonus);
  const parts = [
    trait.name === 'Target' ? `Against ${trait.value}` : `${trait.name} ${trait.value} (${half(trait.value)}/${fifth(trait.value)})`,
    dice ? `${dice} ${bonus > 0 ? 'bonus' : 'penalty'} ${dice === 1 ? 'die' : 'dice'}` : '',
    ticked ? `✓ ${skill} marked to improve` : '',
  ].filter(Boolean).join(', ');
  const mine = roll.user_id === opts.me;
  const offer = mine && luckOffer(roll, opts.luck);
  const actions = [];
  if (roll.rerolled) actions.push(el('span', { class: 'muted small' }, 'Pushed ↓'));
  else if (mine) {
    if (canPush(roll)) actions.push(el('button', { class: 'btn btn-small', onclick: () => opts.onPush(roll) }, '🗘 Push the roll'));
    if (offer) {
      actions.push(el('button', { class: 'btn btn-small', onclick: () => opts.onLuck(roll, offer) },
        `🍀 Spend ${offer.cost} Luck: ${LEVELS[offer.level]} success`));
    }
  }
  if (opts.isST && !roll.rerolled) {
    const pick = el('select', { 'aria-label': 'Difficulty', onchange: () => opts.onDifficulty(roll, Number(pick.value)) },
      DIFFICULTIES.map(([n, name]) => el('option', { value: n, selected: n === roll.difficulty }, name)));
    actions.push(el('label', { class: 'difficulty small' }, 'Difficulty', pick));
  }
  return rollFrame(roll, opts, {
    label: roll.kind === 'push' ? `${roll.label} (pushed)` : roll.label,
    body: [hundred(roll.detail), el('div', { class: 'roll-parts' }, parts), checkVerdict(roll)], actions,
  });
}

const HIGHEST = { max: 'maximum damage (Extreme success)', impale: 'maximum damage plus the weapon dice again (Extreme success, impaling)' };

function diceRow({ terms = [] }) {
  return el('div', { class: 'dice-row' }, terms.map((t, i) => [
    i ? el('span', { class: 'dice-op' }, t.value < 0 ? '−' : '+') : null,
    t.dice?.length ? t.dice.map((n) => die(String(n), `${t.text}: ${n}`, 'die-units')) : el('span', { class: 'dice-op' }, String(Math.abs(t.value))),
  ]));
}

function diceCard(roll, opts) {
  const { formula, mode, terms, total } = roll.detail;
  return rollFrame(roll, opts, {
    body: [diceRow({ terms }),
      el('div', { class: 'roll-parts' }, [prettyFormula(formula), ...terms.filter((t) => /DB/.test(t.text)).map((t) => t.text), HIGHEST[mode]].filter(Boolean).join(', ')),
      verdict({ text: String(total), tone: 'plain' })],
  });
}
/** "1D8+HALFDB", as the database tidies it, the way a book prints it */
export const prettyFormula = (f) => String(f ?? '').replace(/HALFDB/g, '½ DB').replace(/([+-])/g, ' $1 ').replace('-', '−').trim();

const SANITY = { success: { text: 'Success', tone: 'ok' }, failure: { text: 'Failure', tone: 'dim' }, fumble: { text: 'Fumble', tone: 'blood' } };
const SHAKEN = {
  int_roll: '5 or more at once: make an INT roll. On a success they go temporarily insane.',
  san_fifth: 'They have lost a fifth of their Sanity. If that was within one day, they go indefinitely insane.',
  san_zero: 'They have no Sanity left.',
};

function sanityCard(roll, opts) {
  const { losses, loss, before, after } = roll.detail;
  return rollFrame(roll, opts, {
    body: [hundred(roll.detail),
      el('div', { class: 'roll-parts' }, [`Sanity ${before}`, `loss ${losses}`, loss?.terms?.some((t) => t.dice?.length) ? `${prettyFormula(loss.formula)} rolled ${loss.total}` : ''].filter(Boolean).join(', ')),
      verdict(SANITY[roll.outcome] ?? SANITY.failure, before === after ? 'nothing lost' : `lost ${before - after}`, roll.effect),
      (roll.flags || []).map((f) => (SHAKEN[f] ? el('p', { class: 'small shaken' }, `⚠ ${SHAKEN[f]}`) : null))],
  });
}

function improveCard(roll, opts) {
  const { results = [], sanity, luck } = roll.detail;
  const row = (name, was, rolled, gain, now) => el('li', { class: gain ? 'gained' : null }, el('strong', {}, name), gain ? ` ${was} → ${now}` : ` ${was}`,
    el('span', { class: 'muted' }, ` (rolled ${rolled}, ${gain ? `+${gain}` : 'no change'})`));
  return rollFrame(roll, opts, {
    body: [
      el('ul', { class: 'improved' },
        results.map((r) => (r.skipped ? el('li', {}, el('strong', {}, r.name), el('span', { class: 'muted' }, ' never improves this way')) : row(r.name, r.before, r.roll, r.gain, r.after))),
        luck ? row('Luck', luck.before, luck.roll, luck.gain, luck.after) : null,
        sanity ? el('li', { class: 'gained' }, el('strong', {}, 'Sanity'), ` ${sanity.before} → ${sanity.after}`, el('span', { class: 'muted' }, ` (+${sanity.gain} for reaching 90 in ${sanity.skills.join(' and ')})`)) : null),
      verdict(roll.successes ? { text: `${roll.successes} improved`, tone: 'ok' } : { text: 'Nothing improved', tone: 'dim' })],
  });
}

const CARDS = { check: checkCard, push: checkCard, dice: diceCard, sanity: sanityCard, improve: improveCard };
/** opts: rollFrame's, and { me, isST, luck: what the roller has left, or null, onPush, onLuck(roll, offer), onDifficulty } */
export const investigatorCard = (roll, opts) => (CARDS[roll.kind] ?? checkCard)(roll, opts);
