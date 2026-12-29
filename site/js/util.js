// DOM and small helpers. el() builds elements the way MundusMaker's does: null/false
// children are skipped and child arrays are flattened, so views can be written as trees.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'value' && 'value' in node) node.value = v ?? '';
    else if (k === 'checked' || k === 'disabled' || k === 'selected') node[k] = !!v;
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const compareNames = (a, b) => collator.compare(String(a ?? ''), String(b ?? ''));

/** An integer from anything a sheet might hold ("3", 3, "3.0"), clamped; dflt otherwise. */
export function int(v, lo, hi, dflt) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d{1,6}(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.floor(n))) : dflt;
}

/** Equal as JSON, whatever the key order: the live feed and the API order the same row differently. */
export function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
}

/** Makes a `draw` that does nothing while what it shows, `shows()`, is what it showed last time. */
export function ifChanged(shows, draw) {
  let drawn;
  return () => {
    const now = JSON.stringify(shows());
    if (now === drawn) return;
    drawn = now;
    draw();
  };
}

const SPOTS = 'input, textarea, select, button, summary, a[href], [tabindex="0"]';

/** Puts a redrawn piece in place of the old one, with the keyboard focus and the text cursor back where they were. */
export function swap(old, fresh) {
  const from = old.contains(document.activeElement) ? document.activeElement : null;
  const before = from ? [...old.querySelectorAll(SPOTS)] : [];
  const cursor = from && [from.selectionStart, from.selectionEnd, from.scrollTop];
  old.replaceWith(fresh);
  if (!from) return;
  const after = [...fresh.querySelectorAll(SPOTS)];
  const twin = (e) => e?.tagName === from.tagName && e.getAttribute('aria-label') === from.getAttribute('aria-label') && e.value === from.value;
  // the same place when nothing came or went, otherwise the one that says and holds the same
  const to = after.length === before.length ? after[before.indexOf(from)] : after.find(twin);
  if (!to) return;
  to.focus({ preventScroll: true });
  if (cursor[0] != null && to.setSelectionRange) to.setSelectionRange(cursor[0], cursor[1]);
  to.scrollTop = cursor[2];
}

/** Makes `nodes` the children of `parent` without touching those already in place, so typing in one is never cut off. */
export function patchChildren(parent, nodes) {
  const want = nodes.flat(Infinity).filter((n) => n != null && n !== false);
  for (const c of [...parent.childNodes]) if (!want.includes(c)) c.remove();
  let next = parent.firstChild;
  for (const n of want) {
    if (n === next) next = next.nextSibling;
    else parent.insertBefore(n, next);
  }
}

const ordinals = new Intl.PluralRules('en', { type: 'ordinal' });
/** 1st, 2nd, 3rd, 4th, 11th… */
export const nth = (n) => n + { one: 'st', two: 'nd', few: 'rd', other: 'th' }[ordinals.select(n)];

export function fmtTime(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function fmtDay(iso) {
  return new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

// Per-browser conveniences only (chosen character, volume); nothing that must be shared.
export function stored(key, value) {
  const k = `elysium.${key}`;
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(k) ?? 'null');
    if (value === null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(value));
  } catch { /* private mode: forget it */ }
  return value ?? null;
}

/** One of the games' lists in site/data/. */
export async function gameLists(file) {
  const answer = await fetch(new URL(`../data/${file}`, import.meta.url)).catch(() => null);
  if (!answer?.ok) throw new Error("Couldn't load the game's lists. Check your connection and try again.");
  return answer.json();
}

// Toasts and notices belong above everything, an open dialog included. A dialog sits in the
// browser's top layer, where the last thing shown is on top, so their hosts are popovers and
// are shown again whenever they have something new to say.
function raise(host) {
  if (!host.isConnected) document.body.append(host);
  if (!host.showPopover) return; // an older browser: over the page, but under a dialog
  if (host.matches(':popover-open')) host.hidePopover();
  host.showPopover();
}

let toastHost = null;
export function toast(message, { tone = 'info', ms = 3600 } = {}) {
  toastHost ??= el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite', popover: 'manual' });
  for (const old of [...toastHost.children]) if (old.textContent === message) old.remove(); // once is enough
  const t = el('div', { class: `toast toast-${tone}` }, message);
  raise(toastHost);
  toastHost.append(t);
  setTimeout(() => { t.classList.add('toast-out'); setTimeout(() => t.remove(), 300); }, ms);
}

let noticeHost = null;
const notices = new Map();
/** A line that stays up while something is wrong (edits that can't be saved, a lost connection). null takes it down. */
export function notice(key, message) {
  if ((notices.get(key) ?? null) === message) return;
  if (message) notices.set(key, message);
  else notices.delete(key);
  noticeHost ??= el('div', { class: 'notices', role: 'status', popover: 'manual' });
  noticeHost.replaceChildren(...[...notices.values()].map((m) => el('p', {}, m)));
  if (notices.size) raise(noticeHost);
}

export const fail = (err) => toast(err?.message || String(err), { tone: 'error', ms: 6000 });

/**
 * A modal dialog. Returns { dialog, close, dismiss }. body may be a node or an array of nodes.
 * close() just closes it, once saved. dismiss() is what ✕, Escape, a click outside and a Cancel
 * button do: with `guard`, it asks first when something in the dialog has been changed.
 */
export function modal(title, body, { wide = false, onClose = null, actions = null, guard = false } = {}) {
  const dialog = el('dialog', { class: `modal${wide ? ' modal-wide' : ''}` },
    el('div', { class: 'modal-head' },
      el('h2', {}, title),
      el('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dismiss() }, '✕')),
    el('div', { class: 'modal-body' }, body),
    actions ? el('div', { class: 'modal-actions' }, actions) : null);
  const holds = () => JSON.stringify([...dialog.querySelectorAll('input, textarea, select')].map((f) => f.value));
  const opened = holds();
  let closed = false, asking = false;
  async function dismiss() {
    if (closed || asking) return;
    if (guard && holds() !== opened) {
      asking = true;
      const sure = await confirmDialog('What you changed here has not been saved.',
        { title: 'Close without saving?', ok: 'Close without saving', cancel: 'Keep editing', danger: true });
      asking = false;
      if (!sure) return;
    }
    close();
  }
  function close() {
    if (closed) return;
    closed = true;
    dialog.close();
    dialog.remove();
    onClose?.();
  }
  // Escape comes as a key press, a phone's Back gesture only as "cancel". A file picker that is
  // closed sends a "cancel" of its own up through the form, which is not about the dialog.
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    dismiss();
  });
  dialog.addEventListener('cancel', (e) => { if (e.target === dialog) { e.preventDefault(); dismiss(); } });
  // the browser doesn't always wait for an answer: then the dialog comes back to ask
  dialog.addEventListener('close', () => { if (!closed) { dialog.showModal(); dismiss(); } });
  // a click outside is pressed and let go there; text selected past the edge is not one
  let pressed = null, released = null;
  dialog.addEventListener('pointerdown', (e) => { pressed = e.target; });
  dialog.addEventListener('pointerup', (e) => { released = e.target; });
  dialog.addEventListener('click', (e) => { if (e.target === dialog && pressed === dialog && released === dialog) dismiss(); });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close, dismiss };
}

export function confirmDialog(message, { ok = 'OK', cancel = 'Cancel', danger = false, title = 'Are you sure?' } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const { close } = modal(title, el('p', {}, message), {
      onClose: () => resolve(answer),
      actions: [
        el('button', { class: 'btn', onclick: () => close() }, cancel),
        el('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => { answer = true; close(); } }, ok),
      ],
    });
  });
}

/** `options`: what the box suggests; anything else can be typed too */
export function promptDialog(title, { label = '', value = '', placeholder = '', ok = 'OK', maxlength = 80, options = [] } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const input = el('input', { type: 'text', value, placeholder, maxlength, 'aria-label': label || title, list: options.length ? 'prompt-options' : null });
    const form = el('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); answer = input.value.trim() || null; close(); } },
      label ? el('label', { class: 'field' }, el('span', {}, label), input) : input,
      options.length ? el('datalist', { id: 'prompt-options' }, options.map((o) => el('option', { value: o }))) : null);
    const { close } = modal(title, form, {
      onClose: () => resolve(answer),
      actions: [
        el('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'),
        el('button', { class: 'btn btn-primary', type: 'button', onclick: () => form.requestSubmit() }, ok),
      ],
    });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

export function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied.');
  } catch {
    await promptDialog('Copy this', { value: text, ok: 'Done', maxlength: 2000 });
  }
}

/**
 * Light markdown for handouts and descriptions: paragraphs, **bold**, *italic*, line breaks.
 * Everything is escaped first, so the only tags that can come out are these four.
 */
export function richHtml(text) {
  const html = esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>');
  return html.split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

export function richText(text) {
  const wrap = el('div', { class: 'rich' });
  wrap.innerHTML = richHtml(text);
  return wrap;
}

export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
