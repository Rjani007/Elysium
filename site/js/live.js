// The live feed tells a page what happens while it is connected, and nothing about what
// happened while it wasn't: before the feed started, during a dropped connection, while a
// laptop slept. So a page loads again each time the feed starts or comes back, and says so
// while it is down.

import { notice, same } from './util.js';

const ASLEEP_MS = 20000; // hidden longer than this, a tab may have missed something without noticing
const SILENT_MS = 8000; // if the server hasn't said by then that the feed has started, take it that it has
const RETRY_MS = 5000;

/**
 * Runs `load` one at a time. A call made while it runs waits for one more run, so an answer is
 * never older than its question and a burst of changes costs two loads, not twenty.
 */
export function oneAtATime(load) {
  let running = null, next = null;
  const run = () => (running = load().finally(() => { running = null; }));
  const ask = () => {
    if (!running) return run();
    return next ??= running.catch(() => {}).then(() => { next = null; return run(); });
  };
  ask.busy = () => !!running;
  return ask;
}

/**
 * The newest rows of a feed: loaded as a page of about `limit`, then kept up to date one by one.
 * A page is older than whatever the feed brought, changed or deleted while it was loading, so
 * that is laid over it. A row that hasn't changed stays the same object.
 */
export function liveRows(limit) {
  let rows = new Map();
  const loading = new Set(); // for each page on its way, what came meanwhile: id -> row, or null if deleted
  return {
    has: (id) => rows.has(id),
    all: () => [...rows.values()],
    /** Adds or updates one row. True if it wasn't there. */
    set(row) {
      const held = rows.get(row.id);
      for (const since of loading) since.set(row.id, row);
      if (held && same(held, row)) return false;
      rows.set(row.id, row);
      if (!held && rows.size > limit * 2) rows.delete(rows.keys().next().value);
      return !held;
    },
    delete(id) {
      for (const since of loading) since.set(id, null);
      return rows.delete(id);
    },
    /** `ask()` resolves to the page, oldest row first. */
    async load(ask) {
      const since = new Map();
      loading.add(since);
      try {
        const page = new Map((await ask()).map((row) => [row.id, row]));
        for (const [id, row] of since) { if (row) page.set(id, row); else page.delete(id); }
        for (const [id, row] of page) if (same(rows.get(id), row)) page.set(id, rows.get(id));
        rows = page;
      } finally { loading.delete(since); }
    },
  };
}

/**
 * Subscribes `channel` and keeps the page caught up: `catchUp()` loads and draws whatever may
 * have been missed. Returns the function that ends it; removing the channel is the caller's.
 */
export function goLive(channel, catchUp, onJoin = () => {}) {
  const run = oneAtATime(catchUp);
  let timer = null, up = false, joined = false, ended = false, hiddenAt = Infinity;

  async function ready() {
    clearTimeout(timer);
    up = true;
    try {
      await run();
      if (up && !ended) notice('live', null);
    } catch { if (up && !ended) timer = setTimeout(ready, RETRY_MS); }
  }
  function lost(message = 'Connection lost. Reconnecting…') {
    clearTimeout(timer);
    up = false;
    notice('live', message);
  }

  channel
    .on('system', {}, (m) => { if (!ended && m.extension === 'postgres_changes' && m.status === 'ok') ready(); })
    .subscribe((status) => {
      if (ended) return;
      joined = status === 'SUBSCRIBED';
      if (joined) {
        onJoin();
        timer = setTimeout(ready, SILENT_MS);
      } else lost(status === 'CLOSED' ? 'The live connection was closed. Reload this page to get it back.' : undefined);
    });

  const onVisible = () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (up && Date.now() - hiddenAt >= ASLEEP_MS) ready();
  };
  const onOffline = () => lost();
  const onOnline = () => { if (joined) ready(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);

  return () => {
    ended = true;
    clearTimeout(timer);
    notice('live', null);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
  };
}
