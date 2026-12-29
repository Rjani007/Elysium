// Your chronicles, starting a new one, joining with an invite.
import { sb, q, call, currentUser } from '../supa.js';
import { el, fail, compareNames } from '../util.js';
import { go, topbar, footer } from '../main.js';
import { ALL_GAMES, gameOf } from '../games.js';

export async function render(root) {
  const me = currentUser();
  const memberships = await q(sb.from('chronicle_members')
    .select('role, chronicle:chronicles(id, name, description, system, created_at)')
    .eq('user_id', me.id));
  const list = memberships.filter((m) => m.chronicle).sort((a, b) => compareNames(a.chronicle.name, b.chronicle.name));

  const name = el('input', { required: true, maxlength: 80 });
  const description = el('textarea', { rows: 2, maxlength: 4000 });
  const role = el('p', { class: 'muted small' });
  // whichever was played last is the likely one
  const last = memberships.filter((m) => m.chronicle).sort((a, b) => b.chronicle.created_at.localeCompare(a.chronicle.created_at))[0];
  let game;
  function choose(picked) {
    game = picked;
    name.placeholder = game.examples.chronicle;
    description.placeholder = game.examples.about;
    role.textContent = `You'll be its ${game.gm}. It starts with one table and an invite link for your players.`;
  }
  const games = el('fieldset', { class: 'game-choice' }, el('legend', {}, 'Game'), ALL_GAMES.map((g) => el('label', { class: 'game-option' },
    el('input', { type: 'radio', name: 'game', value: g.key, checked: g === gameOf(last?.chronicle.system), onchange: () => choose(g) }),
    el('span', { class: 'game-icon', 'aria-hidden': 'true' }, g.icon),
    el('span', {}, el('strong', {}, g.name), el('span', { class: 'muted small' }, g.edition)))));
  choose(gameOf(last?.chronicle.system));
  const invite = el('input', { placeholder: 'Paste an invite link or code', 'aria-label': 'Invite link or code' });

  root.append(topbar('Chronicles'), el('main', { class: 'page' },
    el('section', {},
      el('h1', {}, 'Your chronicles'),
      list.length
        ? el('div', { class: 'cards' }, list.map(({ role, chronicle: c }) =>
          el('a', { class: 'card card-link', href: `#/c/${c.id}` },
            el('div', { class: 'row spread' }, el('h2', {}, c.name), el('span', { class: `badge badge-${role}` }, role === 'storyteller' ? gameOf(c.system).teller : 'Player')),
            el('p', { class: 'muted small' }, `${gameOf(c.system).icon} ${gameOf(c.system).name}`),
            c.description ? el('p', { class: 'muted clamp' }, c.description) : null)))
        : el('p', { class: 'muted' }, 'No chronicles yet. Start one, or use the invite link you were sent.')),
    el('div', { class: 'two-col' },
      el('form', {
        class: 'card stack',
        onsubmit: async (e) => {
          e.preventDefault();
          try { go(`#/c/${await call('create_chronicle', { p_name: name.value.trim(), p_description: description.value.trim(), p_system: game.key })}`); } catch (err) { fail(err); }
        },
      },
      el('h2', {}, 'Start a chronicle'),
      games, role,
      el('label', { class: 'field' }, el('span', {}, 'Name'), name),
      el('label', { class: 'field' }, el('span', {}, 'Description'), description),
      el('button', { class: 'btn btn-primary', type: 'submit' }, 'Create')),
      el('form', {
        class: 'card stack',
        onsubmit: (e) => {
          e.preventDefault();
          const code = invite.value.trim().match(/(?:#\/join\/)?([a-z0-9]{6,})\s*$/i)?.[1];
          if (code) go(`#/join/${code.toLowerCase()}`);
          else fail(new Error("That doesn't look like an invite link."));
        },
      },
      el('h2', {}, 'Join a table'),
      el('p', { class: 'muted small' }, 'Whoever runs the game can copy an invite link from the chronicle page.'),
      invite,
      el('button', { class: 'btn', type: 'submit' }, 'Join'))),
    footer()));
}
