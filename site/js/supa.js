// The one Supabase client. supabase-js is vendored (site/vendor/supabase.js, a UMD build)
// and loaded by index.html before the modules, so there is no build step.

import { config, configured } from '../config.js';

export { configured };

// A connection can go quiet without failing. A request sent into it would wait for minutes, and
// hold up what comes after it, so each is given up in time; only files may take as long as they need.
const GIVE_UP_MS = 30000;

// What is still being saved when the page closes, reloads or goes to the background is marked
// `keepalive`, so the browser finishes it without the page. Browsers allow 64 KB of that at a time.
let leaving = false, kept = 0;
window.addEventListener('pagehide', () => { leaving = true; }, true);
window.addEventListener('pageshow', () => { leaving = false; }, true);
document.addEventListener('visibilitychange', () => { leaving = document.visibilityState === 'hidden'; }, true);
function lastingFetch(input, init = {}) {
  const signal = init.signal ?? (String(input).includes('/storage/v1/') ? null : AbortSignal.timeout?.(GIVE_UP_MS));
  const size = typeof init.body === 'string' ? new TextEncoder().encode(init.body).length : 0;
  if (!leaving || !size || kept + size > 60000) return fetch(input, { ...init, signal });
  kept += size;
  return fetch(input, { ...init, signal, keepalive: true }).finally(() => { kept -= size; });
}

export const sb = configured
  ? window.supabase.createClient(config.url, config.key, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      global: { fetch: lastingFetch },
    })
  : null;

// Database errors arrive as "message" plus a Postgres code; the functions in
// supabase/migrations already write their messages for players.
function friendly(error, status) {
  const msg = String(error?.message || error || 'Something went wrong.');
  if (/Failed to fetch|NetworkError|Load failed|aborted|timed out/i.test(msg)) {
    return 'Could not reach the server. Check your connection and try again.';
  }
  if (status === 401 || /JWT expired|invalid JWT|not authenticated/i.test(msg)) return 'Your sign-in expired. Please sign in again.';
  if (error?.code === '42501' && /permission denied/i.test(msg)) return "You don't have permission to do that.";
  if (error?.code === '23505') return 'That already exists.';
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}
// `offline`: no answer came. `temporary`: the same request may well work later (no answer, a
// sign-in being renewed, a busy server); anything else is the database saying no.
export function problem(error, status) {
  const offline = !status;
  return Object.assign(new Error(friendly(error, status)), { offline, temporary: offline || [401, 408, 429].includes(status) || status >= 500 });
}

/** Calls a database function. `timeout` (ms) gives up on a connection that has gone quiet. */
export async function call(fn, args = {}, { timeout = 0 } = {}) {
  const query = sb.rpc(fn, args);
  let timer = null;
  if (timeout) {
    const quiet = new AbortController();
    query.abortSignal(quiet.signal);
    timer = setTimeout(() => quiet.abort(), timeout);
  }
  const { data, error, status } = await query;
  clearTimeout(timer);
  if (error) throw problem(error, status);
  return data;
}

/** Awaits a supabase-js query builder and returns its data, throwing a readable error. */
export async function q(builder) {
  const { data, error, status } = await builder;
  if (error) throw problem(error, status);
  return data;
}

let me = null;
export function currentUser() { return me; }
export function setCurrentUser(user) { me = user; }

let offset = 0;
/** Milliseconds between this computer's clock and the database's (music sync uses it). */
export async function syncClock() {
  const t0 = Date.now();
  const server = await call('server_now');
  const t1 = Date.now();
  offset = server - (t0 + t1) / 2;
  return offset;
}
export const serverNow = () => Date.now() + offset;
