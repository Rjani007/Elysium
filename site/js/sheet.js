// The sheet, editable in place, whatever the game: a game's own sections are in v5sheet.js
// and cocsheet.js (games.js), which must be loaded before a sheet is drawn. Every change is one small patch_character call
// (a single field, merged by the database), so two people editing at once, or a rouse
// check landing while someone clicks a dot, never overwrite each other's work. savequeue.js
// keeps what is typed here until the database has it, whatever arrives meanwhile.
//
// sheetView(character, opts) returns { node, data, replaced(data), redraw(), flush(), destroy() }
// and keeps character.data up to date. A sheet that comes from elsewhere goes to sheetArrived().
//   opts.editable  allow changes (owner or storyteller)
//   opts.preview   a sheet that belongs to no character yet: drawn, and nothing else
//   opts.compact   the table's rolling sheet: only what is rolled, and its names pick dice
//   opts.isPicked(key) / opts.onPick(key)   dice-tray selection (compact)
//   opts.onRollPower(power, disc)           Vampire: a power's dice pool or rouse checks (compact)
//   opts.onDamage(weapon, formula)          Call of Cthulhu: a weapon's damage (compact)
//   opts.onChange(data)                     after any change, made here or elsewhere

import { call, currentUser } from './supa.js';
import { el, fail, int, notice, swap } from './util.js';
import { saveQueue } from './savequeue.js';
import { gameOf } from './games.js';

// ---------- unsaved edits ----------

// One queue per character, kept while anything in it is still unsaved: a sheet left while the
// connection is down goes on trying, and shows what is waiting when it is opened again.
const queues = new Map();
const queueId = (character) => `${currentUser()?.id}:${character.id}`;

function queueFor(character) {
  const user = currentUser()?.id, id = queueId(character);
  let q = queues.get(id);
  if (!q) {
    q = saveQueue(character.data, {
      send: async (path, value) => {
        if (currentUser()?.id !== user) throw Object.assign(new Error('You are signed out.'), { temporary: true });
        return call('patch_character', { p_id: character.id, p_path: path, p_value: value }, { timeout: 15000 });
      },
      onRefused: fail,
      onState: () => { letGo(id); tellUnsaved(); },
    });
    q.onData = (data, keys) => { q.character.data = data; q.show?.(data, keys); };
  } else if (q.character !== character) q.arrived(character.data); // this one was loaded since
  queues.set(id, q);
  q.character = character;
  character.data = q.data;
  return q;
}
/** Forgets a queue once its sheet is closed and everything in it is safe. */
function letGo(id) {
  const q = queues.get(id);
  if (q?.idle && !q.show) queues.delete(id);
}
const inTrouble = () => [...queues.values()].find((q) => q.trouble);
function tellUnsaved() {
  const q = inTrouble();
  notice('unsaved', !q ? null
    : q.trouble.offline ? `Can't reach the server. Your changes to ${q.character.name} are kept here and saved when it answers.`
    : `${q.trouble.temporary ? 'Not saved yet' : 'Not saved'}: your changes to ${q.character.name}. ${q.trouble.message}`);
}

/** Takes in a sheet from the live feed, or (with `since`, a time) one loaded afresh that was asked for then. Edits still waiting here stay on top. */
export function sheetArrived(character, data, since = null) {
  const q = queues.get(queueId(character));
  if (q) q.arrived(data, since);
  else character.data = data;
}

// Leaving, reloading or switching away on a phone may be the last thing this page does.
const handOver = () => { for (const q of queues.values()) q.leave(); };
window.addEventListener('pagehide', handOver);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') handOver(); });
window.addEventListener('online', () => { for (const q of queues.values()) q.retry(); });
window.addEventListener('beforeunload', (e) => {
  if (!inTrouble()) return;
  e.preventDefault();
  e.returnValue = true; // browsers before 2024 ask only when this is set
});

// ---------- the sheet ----------

export function sheetView(character, opts = {}) {
  const editable = !!opts.editable;
  const saves = opts.preview ? { data: character.data, flush() {} } : queueFor(character);
  let data = saves.data;
  const node = el('div', { class: `sheet${opts.compact ? ' sheet-compact' : ''}` });

  // Something changed that wasn't done on this sheet: someone else's edit, a Rouse check, a
  // value the database put right or refused.
  const show = (next, keys) => {
    data = next;
    repaint(keys);
    opts.onChange?.(data);
  };
  saves.show = show;

  // An edit made here shows at once and is saved `wait` ms after the last keystroke. `shown` is
  // the part it was typed in, which shows it already.
  function write(path, value, wait = 0, shown = null) {
    data = character.data = saves.edit(path, value, wait);
    repaint(new Set([path[0]]), shown);
    opts.onChange?.(data);
  }
  const setNum = (path, value) => write(path, value);

  // ---------- widgets ----------

  function dots(value, max, { min = 0, label, path }) {
    const canEdit = editable && !!path;
    const wrap = el('span', {
      class: 'dots', role: 'slider', tabindex: canEdit ? 0 : -1, 'aria-label': label,
      'aria-valuemin': min, 'aria-valuemax': max, 'aria-valuenow': value, 'aria-readonly': String(!canEdit),
    });
    for (let i = 1; i <= max; i++) {
      wrap.append(el('span', { class: `dot${i <= value ? ' on' : ''}${i > 5 && i % 5 === 1 ? ' gap' : ''}`, dataset: { n: i } }));
    }
    if (canEdit) {
      wrap.addEventListener('click', (e) => {
        const n = Number(e.target.dataset?.n);
        if (!n) return;
        setNum(path, Math.max(min, n === value ? n - 1 : n));
      });
      wrap.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = Math.max(min, Math.min(max, value + step));
        if (next !== value) setNum(path, next);
      });
    }
    return wrap;
  }

  const held = (path) => path.reduce((d, k) => d?.[k], data);

  // `at` is a field's name, or the path to one inside another: ['backstory', 'traits']
  function textField(at, label, { multiline = false, placeholder = '', list = null, wide = false, rows = 3 } = {}) {
    const part = drawing;
    const path = [at].flat();
    const value = held(path) ?? '';
    const input = multiline
      ? el('textarea', { rows, placeholder, disabled: !editable }, String(value))
      : el('input', { value: String(value), placeholder, disabled: !editable, list });
    input.addEventListener('input', () => write(path, input.value, 700, part));
    return el('label', { class: `field${wide ? ' wide' : ''}`, dataset: { keys: path[0] } }, el('span', {}, label), input);
  }

  // A number is saved as it is typed, like text, and put within its limits on leaving the field.
  function numInput(path, lo, hi, dflt, onWrite = () => {}, attrs = {}) {
    const part = drawing;
    const input = el('input', { type: 'number', min: lo, max: hi, value: int(held(path), lo, hi, dflt), disabled: !editable, ...attrs });
    const save = () => {
      const n = int(input.value, lo, hi, dflt);
      if (n !== held(path)) write(path, n, 700, part);
      onWrite();
      return n;
    };
    input.addEventListener('input', () => { if (input.value !== '') save(); }); // emptied, to type another
    input.addEventListener('change', () => { input.value = save(); });
    return input;
  }
  const numField = (path, label, lo, hi, dflt, onWrite) => el('label', { class: 'field narrow' }, el('span', {}, label), numInput(path, lo, hi, dflt, onWrite));

  // Dots that edit a list item rather than a sheet path.
  function ratingDots(value, onSet, label, max = 5) {
    const v = int(value, 0, max, 0);
    const wrap = el('span', { class: 'dots', role: 'slider', tabindex: editable ? 0 : -1, 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': v });
    for (let n = 1; n <= max; n++) wrap.append(el('span', { class: `dot${n <= v ? ' on' : ''}`, dataset: { n } }));
    if (editable) {
      wrap.addEventListener('click', (e) => { const n = Number(e.target.dataset?.n); if (n) onSet(n === v ? n - 1 : n); });
      wrap.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (step) { e.preventDefault(); onSet(Math.max(0, Math.min(max, v + step))); }
      });
    }
    return wrap;
  }

  // A trait name: in the compact sheet it is a toggle that adds the trait to the dice tray.
  function traitName(key, label, value, [add, remove] = ['Add to the dice pool', 'Remove from the dice pool']) {
    if (!opts.compact || !opts.onPick) return el('span', { class: 'trait-name' }, label);
    const picked = opts.isPicked?.(key);
    return el('button', {
      class: `trait-name pick${picked ? ' picked' : ''}${value === 0 ? ' zero' : ''}`, type: 'button',
      'aria-pressed': String(!!picked), title: picked ? remove : add,
      onclick: () => opts.onPick(key),
    }, label);
  }

  // A list edited as a whole: rows render with renderRow(item, i, changed, remove). A `legend`
  // stands over the rows while there are any, and `more` beside the button that adds one.
  function listEditor(key, { title, empty, renderRow, blank, addLabel, legend = null, more = null }) {
    const part = drawing;
    const items = copyList(data[key]); // the rows below write into these; the sheet gets copies
    const save = () => write([key], items, 900, part);
    const body = el('div', { class: 'list-edit' });
    const redrawList = () => {
      body.replaceChildren(...(items.length ? [...(legend ? [legend] : []), ...items.map((item, i) => renderRow(item, i, save, () => { items.splice(i, 1); save(); redrawList(); }))]
        : [el('p', { class: 'muted small' }, empty)]));
    };
    redrawList();
    const add = editable ? el('button', { class: 'link-btn', type: 'button', onclick: () => { items.push(blank()); save(); redrawList(); } }, addLabel) : null;
    return section(title, body, add && more ? el('div', { class: 'row wrap' }, more, add) : add, key);
  }
  const copyList = (list) => (Array.isArray(list) ? JSON.parse(JSON.stringify(list)) : []);

  const removeBtn = (remove, label) => (editable ? el('button', { class: 'icon-btn small', type: 'button', 'aria-label': `Remove ${label}`, onclick: remove }, '✕') : null);
  // `number`: the highest number it may hold, for a field that holds one
  const bind = (input, obj, prop, save, { number = 0 } = {}) => {
    input.disabled = !editable;
    input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => {
      obj[prop] = input.type === 'checkbox' ? input.checked : number ? int(input.value, 0, number, 0) : input.value;
      save();
    });
    return input;
  };

  // `keys`: the fields a list edited as a whole is kept in, for repaint()
  function section(title, body, extra = null, keys = null) {
    return el('section', { class: 'sheet-section', dataset: keys ? { keys } : {} }, el('div', { class: 'sheet-section-head' }, el('h3', {}, title), extra), body);
  }

  /** What a game's own sections (v5sheet.js, cocsheet.js) are built from. */
  const kit = {
    opts, editable, compact: !!opts.compact,
    get data() { return data; },
    get part() { return drawing; }, // the section being drawn, for write()
    write, setNum, dots, ratingDots, textField, numField, numInput, traitName, listEditor, copyList, removeBtn, bind, section,
  };

  // ---------- drawing ----------

  // Each part redraws on its own, and only when a field it shows has changed. Nobody has to list
  // those fields: a part draws from a stand-in for the sheet that notes what was looked at.
  let drawing = null;
  const parts = gameOf(character.system).sheet(kit).map((render) => ({ render, node: null, reads: null, stale: false }));

  function build(part) {
    const sheet = data;
    part.reads = new Set();
    part.stale = false;
    data = new Proxy(sheet, { get: (d, key) => { part.reads.add(key); return d[key]; } });
    drawing = part;
    try { return part.render() || el('span', { hidden: true }); } finally { drawing = null; data = sheet; }
  }
  function redraw(part) {
    const fresh = build(part);
    swap(part.node, fresh);
    part.node = fresh;
  }

  // Redraws what shows any of `keys` (everything without them), except `shown`. A part being
  // typed in waits until the typing moves elsewhere, unless the very field or list being typed
  // in has changed: then it has to show the change, or the next keystroke would undo it.
  function repaint(keys = null, shown = null) {
    const at = document.activeElement;
    for (const part of parts) {
      if (part === shown || (keys && ![...part.reads].some((k) => keys.has(k)))) continue;
      const typing = part.node.contains(at) && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName);
      const own = typing && keys && (at.closest('[data-keys]')?.dataset.keys.split(' ') ?? []).some((k) => keys.has(k));
      if (typing && (composing || !own)) part.stale = true;
      else redraw(part);
    }
  }
  let composing = false; // a Japanese or Chinese word half-written in the keyboard's own box
  node.addEventListener('compositionstart', () => { composing = true; });
  node.addEventListener('compositionend', () => { composing = false; });
  node.addEventListener('focusout', () => {
    saves.flush();
    setTimeout(() => { for (const part of parts) if (part.stale && !part.node.contains(document.activeElement)) redraw(part); }, 0);
  });

  for (const part of parts) part.node = build(part);
  node.append(...parts.map((part) => part.node));

  return {
    node,
    get data() { return data; },
    /** The whole sheet was replaced, from a file: edits still waiting were to the old one. */
    replaced: (next) => saves.replaced(next),
    redraw: () => repaint(),
    /** Saves what is waiting now; resolves when that is done or has failed. */
    flush: () => saves.flush(),
    destroy() {
      if (saves.show === show) saves.show = null;
      saves.flush();
      letGo(queueId(character));
    },
  };
}
