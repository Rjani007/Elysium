// The frame every roll in the feed shares: who, what for, when, and what only storytellers
// are shown. A game puts its own dice, verdict and buttons inside (v5dice.js, cocdice.js).
import { el, fmtTime } from './util.js';

/**
 * opts: { fresh, gms: what this game calls storytellers, npcName: (id) => name, for them only:
 *         names an NPC whose roll the players see as the storyteller's }
 * card: { label, body, actions }: what the roll is called, and the nodes above and below the line
 */
export function rollFrame(roll, opts, { label = roll.label, body, actions = [] }) {
  const asNpc = opts.npcName && roll.npc_id ? opts.npcName(roll.npc_id) : null;
  const buttons = actions.filter(Boolean);
  return el('article', {
    class: `roll kind-${roll.kind}${roll.private ? ' roll-private' : ''}${roll.rerolled ? ' roll-superseded' : ''}${opts.fresh ? ' roll-fresh' : ''}`,
    'aria-label': `${roll.who}: ${roll.label}`,
  },
  el('header', { class: 'roll-head' },
    el('span', { class: 'roll-who' }, roll.who),
    asNpc && asNpc !== roll.who ? el('span', { class: 'chip chip-private', title: `Only ${opts.gms} see this; players see "${roll.who}"` }, `🔒 as ${asNpc}`) : null,
    el('span', { class: 'roll-label' }, label),
    roll.private ? el('span', { class: 'chip chip-private', title: `Only the roller and the ${opts.gms} see this` }, '🔒 private') : null,
    el('time', { class: 'roll-time', datetime: roll.created_at }, fmtTime(roll.created_at))),
  body,
  buttons.length ? el('div', { class: 'roll-actions' }, buttons) : null);
}
