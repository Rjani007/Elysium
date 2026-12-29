// The character creator, #/c/<chronicle>/create. The steps come from MundusMaker's wizard for the
// chronicle's game (site/js/mundus/, copied by scripts/mundus.js). This page adds the step list,
// the draft, the summary and the button that creates the character.
//
// A draft is kept in this browser, one per user and chronicle. Nothing is written to the database
// before the last step, and the result goes through the same importer as a character file.

import { sb, q, call, currentUser } from '../supa.js';
import { compareNames, confirmDialog, el, stored, toast } from '../util.js';
import { footer, go, topbar } from '../main.js';
import { loadGame } from '../games.js';
import { fromCreator } from '../importers.js';

const draftKey = (chronicleId) => `draft:${currentUser()?.id}:${chronicleId}`;
/** The draft this browser holds for a chronicle, or null. */
export function draftOf(chronicleId) {
  const saved = stored(draftKey(chronicleId));
  return saved?.version === 1 && saved.draft && typeof saved.draft === 'object' && !Array.isArray(saved.draft) ? saved : null;
}

export async function render(root, chronicleId) {
  const me = currentUser();
  const [[chronicle], members] = await Promise.all([
    q(sb.from('chronicles').select('id, name, system').eq('id', chronicleId)),
    q(sb.from('chronicle_members').select('user_id, role, profile:profiles(display_name)').eq('chronicle_id', chronicleId)),
  ]);
  if (!chronicle) throw new Error("This chronicle doesn't exist, or you aren't a member of it.");
  const game = await loadGame(chronicle.system);
  const { wizard, data } = await game.creator();
  const isST = members.some((m) => m.user_id === me.id && m.role === 'storyteller');
  const back = `#/c/${chronicleId}/characters`;

  const saved = draftOf(chronicleId);
  // what the page knows already
  const draft = saved?.draft ?? (chronicle.system === 'coc7' ? { player: me.displayName } : { chronicle: chronicle.name });
  let stepKey = saved?.stepKey || wizard.steps[0].key;
  let touched = !!saved, finished = false, busy = false;
  let missing = null; // the step whose open question is shown beside the buttons
  let before = null; // the characters by this name there were before the first try to make it
  // a step with nothing to check counts as done once it was opened, or when "Build one for me" filled it in
  const visited = new Set(Array.isArray(saved?.visited) ? saved.visited : []);

  // ---------- the page ----------

  const rail = el('nav', { class: 'wiz-rail', 'aria-label': 'Steps' });
  const body = el('div', { class: 'wiz-body' });
  const summary = el('aside', { class: 'creator-summary', 'aria-label': 'The character so far' });
  const status = el('span', { class: 'small muted', role: 'status' }, saved ? 'Draft restored.' : 'Your draft is kept in this browser.');
  const error = el('p', { class: 'notice warn creator-error', role: 'alert', hidden: true });
  const progress = el('span', { class: 'small muted' });
  const intro = el('p', { class: 'small muted' }, wizard.intro);
  const previous = el('button', { class: 'btn', type: 'button', onclick: () => turn(-1) }, '← Back');
  const next = el('button', { class: 'btn btn-primary', type: 'button', onclick: () => (last() ? finish() : turn(1)) });
  const owner = isST ? el('select', { onchange: () => { draft.playedBy = owner.value; changed(); } },
    [...members].sort((a, b) => compareNames(a.profile?.display_name, b.profile?.display_name)).map((m) => el('option', {
      value: m.user_id, selected: m.user_id === (draft.playedBy ?? me.id),
    }, `${m.profile?.display_name || 'Player'}${m.user_id === me.id ? ' (you)' : ''}`))) : null;
  const controls = el('div', { class: 'row wrap creator-draft-bar' }, progress,
    owner ? el('label', { class: 'inline-field small' }, 'Played by', owner) : null,
    el('span', { class: 'spacer' }),
    el('a', { class: 'small', href: back }, 'Keep the draft and leave'),
    el('button', { class: 'link-btn danger small', type: 'button', onclick: discard }, 'Throw the draft away'));

  root.append(topbar({ href: '#/', label: 'Chronicles' }, { href: back, label: chronicle.name }, 'New character'),
    el('main', { class: 'page creator-page' },
      el('div', { class: 'page-head' }, el('h1', {}, 'Create a character'), el('span', { class: 'muted small' }, `${game.icon} ${game.name}`)),
      intro, controls,
      el('div', { class: 'creator-layout' }, rail,
        el('div', { class: 'creator-main' }, body, el('div', { class: 'row creator-footer' }, error, previous, status, el('span', { class: 'spacer' }), next)),
        summary),
      footer()));

  // ---------- steps ----------

  const ctx = { get data() { return data; }, update: () => { touched = true; show(); }, changed, go: (key) => { touched = true; move(key); } };
  const steps = () => wizard.steps.filter((s) => !s.when || s.when(draft, ctx));
  const at = () => steps().findIndex((s) => s.key === stepKey);
  const last = () => at() === steps().length - 1;

  function save() {
    if (finished || !touched) return;
    stored(draftKey(chronicleId), { version: 1, stepKey, draft, visited: [...visited] });
    status.textContent = draftOf(chronicleId) ? 'Draft kept in this browser.' : "This browser can't keep drafts, so finish before you leave the page.";
  }
  /** Something was answered that needs no redrawing of the step itself. */
  function changed() { touched = true; save(); summarize(); }

  /** What a step still needs, or ''. */
  function open(step) { try { return step.validate?.(draft, ctx) || ''; } catch { return 'Answer the earlier steps first.'; } }
  /** Shows what a step still needs beside the buttons until it is answered. */
  function complain(step) {
    const text = step && open(step);
    missing = text ? step : null;
    error.hidden = !text;
    error.textContent = text ? (step.key === stepKey ? text : `${step.title}: ${text}`) : '';
  }

  function drawRail() {
    const list = steps(), here = at();
    rail.replaceChildren(...list.map((s, i) => {
      const done = i < list.length - 1 && !open(s) && (!s.optional || visited.has(s.key) || !!draft.auto);
      return el('button', {
        type: 'button', class: `wiz-step${i === here ? ' on' : ''}${done ? ' done' : ''}`, 'aria-current': i === here ? 'step' : null,
        onclick: () => {
          // later steps depend on earlier ones, so those have to be answered first
          const gap = i > at() ? steps().slice(0, i).find(open) : null;
          if (gap) complain(gap); else move(s.key);
        },
      }, el('span', { class: 'step-number' }, done ? '✓' : i + 1), el('span', { class: 'step-title' }, s.title));
    }));
  }
  function summarize() {
    drawRail();
    if (missing) complain(missing);
    let shown;
    try { shown = wizard.summary(draft, data); } catch { shown = el('p', { class: 'muted' }, 'Your choices show up here.'); }
    summary.replaceChildren(shown);
  }

  function show() {
    const list = steps();
    if (at() < 0) stepKey = list[0].key;
    const here = at(), step = list[here];
    visited.add(step.key);
    body.replaceChildren(el('h2', { tabindex: -1 }, step.title));
    if (missing !== step) complain(null);
    try { body.append(step.render(draft, ctx)); } catch (err) {
      console.error(err);
      body.append(el('p', { class: 'notice warn' }, `This step would not open: ${err.message}`));
    }
    previous.disabled = busy || here === 0;
    next.disabled = busy;
    next.textContent = here === list.length - 1 ? 'Create the character' : 'Next →';
    progress.textContent = `Step ${here + 1} of ${list.length}`;
    intro.hidden = here > 0;
    summarize();
    save();
  }
  function move(key) {
    if (busy) return;
    stepKey = key;
    show();
    const heading = body.querySelector('h2');
    heading.focus({ preventScroll: true });
    // a new step starts at its top, wherever the old one was scrolled to
    const { top } = heading.getBoundingClientRect();
    if (top < 60 || top > innerHeight / 2) heading.scrollIntoView();
  }
  function turn(by) {
    const list = steps(), step = list[at()];
    if (by > 0 && open(step)) complain(step);
    else if (list[at() + by]) move(list[at() + by].key);
  }
  for (const event of ['input', 'change', 'click']) body.addEventListener(event, changed);

  // ---------- the end ----------

  async function discard() {
    if (!await confirmDialog("Throw this draft away? This can't be undone.", { ok: 'Throw it away', title: 'Your draft', danger: true })) return;
    finished = true;
    stored(draftKey(chronicleId), null);
    go(back);
  }

  async function finish() {
    if (busy) return;
    const gap = steps().find(open);
    if (gap) { move(gap.key); complain(gap); return; }
    const rest = [body, rail, controls];
    const hold = (on) => { busy = on; next.disabled = previous.disabled = on; for (const part of rest) part.inert = on; };
    hold(true);
    error.hidden = true;
    try {
      const made = wizard.finish(draft, ctx);
      const { name, data: sheet } = fromCreator(chronicle.system, made.name, made.data);
      const playedBy = owner?.value || me.id;
      const there = await q(sb.from('characters').select('id').eq('chronicle_id', chronicleId).eq('owner_id', playedBy).eq('name', name).eq('source', 'creator'));
      before ??= there;
      // an earlier try may have worked with its reply lost
      const id = there.find((c) => !before.some((old) => old.id === c.id))?.id
        ?? await call('create_character', { p_chronicle: chronicleId, p_name: name, p_data: sheet, p_source: 'creator', p_owner: playedBy });
      finished = true;
      stored(draftKey(chronicleId), null);
      toast(`${name} is ready to play.`);
      if (root.isConnected) go(`#/ch/${id}`);
    } catch (err) {
      hold(false);
      error.textContent = `The character could not be made: ${err.message} Your draft is still here, so you can try again.`;
      error.hidden = false;
    }
  }

  show();
  window.addEventListener('pagehide', save);
  return () => { save(); window.removeEventListener('pagehide', save); };
}
