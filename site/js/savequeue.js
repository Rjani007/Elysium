// The edits made here to one sheet, until the database is seen to hold them.
//
// An edit shows at once, is saved after a short pause, and stays laid over every sheet that
// arrives until the live feed has shown it back. So someone else's change never wipes a field
// being typed in, and your own clicks coming back late never make a value jump backwards. A
// save that can't reach the server is kept and tried again. Pure (no page, no network):
// sheet.js hands in the function that saves one field, and the tests hand in their own.

import { same } from './util.js';

const ECHO_MS = 10000; // a saved edit is given this long to come back on the live feed
const LONGEST_WAIT = 5000; // someone who never stops typing is still saved this often
const RETRY_MS = [2000, 4000, 8000, 15000, 30000];

const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const at = (data, [a, b]) => (b === undefined ? data?.[a] : data?.[a]?.[b]);
const put = (data, [a, b], v) => ({ ...data, [a]: b === undefined ? v : { ...data?.[a], [b]: v } });

/**
 * One list changed in two places: `mine` here, `theirs` elsewhere, both starting from `base`.
 * Keeps what each side did; a row that both changed stays as it is here.
 */
export function mergeRows(base, mine, theirs) {
  if (same(theirs, base)) return mine;
  const holds = (rows, row) => rows.some((r) => same(r, row));
  const n = base.length;
  if (mine.length >= n && theirs.length >= n) {
    const added = theirs.slice(n);
    return [...base.map((row, i) => (same(mine[i], row) ? theirs[i] : mine[i])), ...added, ...mine.slice(n).filter((r) => !holds(added, r))];
  }
  // a row was removed on one side, so places no longer match up: go by what the rows hold
  const kept = mine.filter((r) => !holds(base, r) || holds(theirs, r));
  return [...kept, ...theirs.filter((r) => !holds(base, r) && !holds(kept, r))];
}

/**
 * send(path, value) saves one field and resolves to the whole sheet as the database now has it.
 * An error with `temporary` set is tried again; any other means the database refused the value.
 * `onData(data, keys)` hears about changes that weren't made through edit().
 */
export function saveQueue(data, { send, onRefused = () => {}, onState = () => {} }) {
  let server = data || {}; // the last sheet that arrived
  let view = server; // the same, with the edits below laid over it
  // 'attributes.strength' -> { path, value, dirty, due, since, out, passed, failed, refused }
  //   dirty: not handed over yet; out: [{ value, saved, at }], handed over but not seen back yet
  const edits = new Map();
  const running = new Set();
  let timer = null, failures = 0, retryAt = 0;

  const busy = (e) => e.out.some((o) => !o.saved);

  // Works out what the page should show, tells it what changed, and sets the next alarm.
  function refresh() {
    for (const [key, e] of edits) if (!e.dirty && !e.refused && !e.out.length) edits.delete(key);
    let next = server;
    for (const e of edits.values()) next = put(next, e.path, e.value);
    const keys = new Set([...Object.keys(view), ...Object.keys(next)].filter((k) => !same(view[k], next[k])));
    plan();
    if (keys.size) {
      view = next;
      queue.onData?.(view, keys);
    }
    onState();
  }

  function plan() {
    clearTimeout(timer);
    let next = Infinity;
    for (const e of edits.values()) {
      if (e.dirty && !busy(e)) next = Math.min(next, Math.max(e.due, retryAt));
      for (const o of e.out) if (o.saved) next = Math.min(next, o.at + ECHO_MS);
    }
    timer = next === Infinity ? null : setTimeout(tick, Math.max(0, next - Date.now()));
  }

  function tick() {
    for (const e of edits.values()) {
      const late = e.out.filter((o) => o.saved && o.at + ECHO_MS <= Date.now());
      if (!late.length) continue;
      // saved but never seen back (the feed was down): the database has it, unless someone
      // else's change to the same field has come through since
      e.out = e.out.filter((o) => !late.includes(o));
      if (!e.passed) server = put(server, e.path, late.at(-1).value);
    }
    refresh();
    sendDue();
  }

  // One save at a time per field, so an older value can never land on top of a newer one.
  function sendDue(all = false) {
    const now = Date.now();
    for (const e of [...edits.values()]) {
      if (e.dirty && !busy(e) && (all || Math.max(e.due, retryAt) <= now)) start(e);
    }
    plan();
  }

  function start(e, parting = false) {
    const saving = save(e, parting).finally(() => running.delete(saving));
    running.add(saving);
  }

  async function save(e, parting) {
    const o = { value: e.value, saved: false, at: 0, parting };
    e.dirty = false;
    e.out.push(o);
    try {
      const saved = at(await send(e.path, o.value), e.path);
      Object.assign(o, { value: saved, saved: true, at: Date.now() });
      failures = retryAt = 0;
      e.failed = null;
      if (!e.dirty && e.out.at(-1) === o) e.value = saved; // as the database tidied it
      // the live feed was quicker than the answer, or the value was already there
      if (e.out[0] === o && same(at(server, e.path), saved)) e.out.shift();
    } catch (err) {
      const seen = !e.out.includes(o); // it did arrive: only the answer was lost
      e.out = e.out.filter((x) => x !== o);
      if (!seen) (err.temporary ? later : refused)(e, o, err);
    }
    refresh();
  }

  function later(e, o, err) {
    if (!e.dirty) Object.assign(e, { dirty: true, due: 0 });
    e.failed = err;
    if (Date.now() < retryAt) return; // several failed together: that is one failure
    retryAt = Date.now() + RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
    failures++;
  }

  // Typed text stays on the screen until it is changed again; a dot or a box goes back.
  function refused(e, o, err) {
    if (!e.dirty && (typeof o.value === 'string' || Array.isArray(o.value))) e.refused = err;
    onRefused(err);
  }

  const queue = {
    onData: null,
    /** The sheet as this page should show it. */
    get data() { return view; },
    /** Nothing waiting, on its way, or still to be seen back. */
    get idle() { return !edits.size; },
    /** Why something isn't saved, if a save has failed. */
    get trouble() {
      for (const e of edits.values()) if (e.failed || e.refused) return e.failed || e.refused;
      return null;
    },

    /** Changes one field here now, and saves it `wait` ms after its last change. */
    edit(path, value, wait = 0) {
      const key = path.join('.');
      const e = edits.get(key) ?? { path, out: [] };
      const now = Date.now();
      if (!e.dirty) e.since = now;
      Object.assign(e, { value: copy(value), dirty: true, refused: null, due: Math.min(now + wait, e.since + LONGEST_WAIT) });
      edits.set(key, e);
      view = put(view, path, e.value);
      if (wait) plan(); else sendDue();
      return view;
    },

    /** The sheet from the live feed, or (with `since`) one loaded afresh that was asked for then. */
    arrived(doc, since = null) {
      const before = server;
      server = doc;
      for (const e of edits.values()) {
        // a fresh load already holds whatever was saved before it was asked for
        const held = since == null ? null : e.out.filter((o) => o.saved && o.at < since).at(-1);
        const was = held ? held.value : at(before, e.path);
        const now = at(doc, e.path);
        if (held) e.out = e.out.filter((o) => !o.saved || o.at >= since);
        if (e.out.length && same(now, e.out[0].value)) { // our own change coming back
          e.out.shift();
          e.passed = false;
        } else if (!same(now, was)) { // someone else's change to this very field
          e.passed = true;
          if (Array.isArray(now) && Array.isArray(e.value)) {
            const merged = mergeRows(Array.isArray(was) ? was : [], e.value, now);
            if (!same(merged, e.value)) Object.assign(e, { value: merged, dirty: !same(merged, now), refused: null, since: Date.now(), due: 0 });
          }
        }
      }
      refresh();
    },

    /** The whole sheet was replaced: edits still waiting were to the old one. */
    replaced(doc) {
      edits.clear();
      server = doc;
      refresh();
    },

    /** Saves everything waiting now. Resolves when that is done, or has failed. */
    async flush() {
      retryAt = 0;
      do {
        sendDue(true);
        await Promise.all(running);
      } while ([...edits.values()].some((e) => e.dirty && !e.failed));
    },

    /** The connection is back: don't wait for the next try. */
    retry() {
      retryAt = 0;
      plan();
    },

    /** The page is closing: hand over everything at once, even what is on its way, which would be cut off with the page. */
    leave() {
      for (const e of [...edits.values()]) if (e.dirty || (busy(e) && !e.out.at(-1).parting)) start(e, true);
    },
  };
  return queue;
}
