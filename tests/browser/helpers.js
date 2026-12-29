// Drives the real site in headless Edge or Chrome against the local Supabase stack
// (npm run db:start), over the DevTools protocol, with nothing to install (Node 22+).
// Every page is a browser of its own, signed in as one of the test's throwaway users.
//
// Elements are found by a JavaScript expression run in the page. Three finders help there:
//   button('Save')     the topmost visible button or link whose text starts like that
//   field('Concept')   the visible box with that label
//   all('.roll')       every visible match of a selector
//
// ELYSIUM_BROWSER picks the browser. ELYSIUM_SITE serves another copy of site/, for example an
// older one, to see a test fail on the code it was written against.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { investigator, localEnv, rpc, rows, sheet, wait } from '../db/helpers.js';

const SITE = resolve(process.env.ELYSIUM_SITE || fileURLToPath(new URL('../../site', import.meta.url)));
const BROWSERS = [process.env.ELYSIUM_BROWSER,
  join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
  join(process.env.ProgramFiles || 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const KEYS = { Tab: 9, Enter: 13, Escape: 27, End: 35, Backspace: 8 };

/** Asks `check` again and again until it gives something, and returns that. */
export async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (err) { last = err; }
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}; last seen: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
    await wait(60);
  }
}

/** What the pages reach the database through, so that a test can cut it like a router switched off. */
async function connection(to) {
  const pairs = new Set();
  let server = null;
  const open = (port) => new Promise((done, failed) => {
    server = net.createServer((near) => {
      const pair = [near, net.connect(to, '127.0.0.1')];
      pairs.add(pair);
      const end = () => { pairs.delete(pair); for (const s of pair) s.destroy(); };
      for (const s of pair) s.on('close', end).on('error', end);
      pair[0].pipe(pair[1]).pipe(pair[0]);
    });
    server.on('error', failed).listen(port, '127.0.0.1', () => done(server.address().port));
  });
  const port = await open(0);
  const cut = () => new Promise((done) => {
    server.close(done);
    for (const pair of pairs) for (const s of pair) s.destroy();
  });
  return { port, cut, mend: () => open(port) };
}

/** Serves the site as it is, except that it looks for the database at `port`. */
async function serve(port) {
  const real = new RegExp(`:${new URL(localEnv().url).port}\\b`, 'g');
  const server = http.createServer(async (req, res) => {
    const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
    try {
      const body = await readFile(join(SITE, file));
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(['index.html', 'config.js'].includes(file) ? String(body).replace(real, `:${port}`) : body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function startBrowser() {
  const exe = BROWSERS.find((b) => b && existsSync(b));
  if (!exe) throw new Error('No Edge or Chrome found; set ELYSIUM_BROWSER.');
  const profile = mkdtempSync(join(tmpdir(), 'elysium-browser-'));
  const child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
  const [port, path] = await until(() => readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n'), 'the browser to start', 20000);
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path.trim()}`);
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });

  const answers = new Map(), sessions = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) { answers.get(msg.id)?.(msg); answers.delete(msg.id); } else sessions.get(msg.sessionId)?.(msg.method, msg.params);
  };
  const send = (method, params = {}, sessionId) => new Promise((done, failed) => {
    answers.set(++id, (msg) => (msg.error ? failed(new Error(`${method}: ${msg.error.message}`)) : done(msg.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    send, sessions,
    async close() {
      // the program that was started may have handed over to another, so the browser is asked to quit
      await Promise.race([send('Browser.close').catch(() => {}), wait(3000)]);
      child.kill();
      for (let i = 0; i < 100; i++) { try { rmSync(profile, { recursive: true, force: true }); return; } catch { await wait(150); } } // until it has let go of its files
    },
  };
}

// Runs in every page before its own scripts.
const inPage = (origin, key, session) => `if (location.origin === ${JSON.stringify(origin)}) {
  localStorage.getItem(${JSON.stringify(key)}) ?? localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(session))});
  window.all = (css) => [...document.querySelectorAll(css)].filter((n) => n.checkVisibility());
  window.button = (text) => all('button, a').filter((n) => n.textContent.trim().startsWith(text)).at(-1);
  window.field = (label) => all('label').filter((l) => (l.querySelector('span') ?? l).textContent.trim() === label).at(-1)?.querySelector('input, textarea, select');
  window.toasts = [];
  new MutationObserver((changes) => { for (const c of changes) for (const n of c.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent); })
    .observe(document, { childList: true, subtree: true });
}`;

/** One headless browser and one copy of the site, for a test file: before(), after() close it. */
export async function browser() {
  const link = await connection(Number(new URL(localEnv().url).port));
  const site = await serve(link.port);
  const origin = `http://localhost:${site.address().port}`;
  const { send, sessions, close } = await startBrowser();

  /** Opens `hash` signed in as `user`, in a browser of its own that closes with the test. */
  async function open(t, user, hash, { width = 1400, height = 900, touch = false } = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const errors = [], requests = [], asked = [], heard = [], flying = new Set();
    let busyAt = 0, paused = null;
    sessions.set(sessionId, (method, p) => {
      if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
      if (method === 'Page.frameNavigated' && !p.frame.parentId) flying.clear();
      if (method === 'Page.javascriptDialogOpening') { asked.push(p.type); cdp('Page.handleJavaScriptDialog', { accept: false }); }
      if (method === 'Network.webSocketFrameReceived') heard.push(p.response.payloadData);
      if (method === 'Network.requestWillBeSent') { requests.push(`${p.request.method} ${p.request.url}`); flying.add(p.requestId); }
      if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') flying.delete(p.requestId);
      if (/^Network\.(request|loading)/.test(method)) busyAt = Date.now();
      if (method === 'Fetch.requestPaused') paused(p);
    });
    t.after(async () => {
      await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      sessions.delete(sessionId);
      assert.deepEqual(errors, [], 'the page ran without errors');
    });

    const ev = async (js) => {
      const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text}`);
      return result.value;
    };
    const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    /** Where the middle of an element is, once it is in view (at once: the feed would glide there). */
    const middle = async (js) => {
      const at = await until(() => ev(`(() => { const n = ${js}; if (!n) return null; n.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
        return { x, y, over: !top || n.contains(top) || top.contains(n) ? null : top.outerHTML.slice(0, 80) }; })()`), js);
      if (at.over) throw new Error(`${js} is under ${at.over}`);
      return at;
    };

    const page = {
      cdp, ev, mouse, middle, errors, requests, asked,
      /** Waits until `js` gives something in the page, and returns it. */
      sees: (js, ms) => until(() => ev(js), js, ms),
      async click(js) { const { x, y } = await middle(js); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); },
      type: (text) => cdp('Input.insertText', { text }),
      async key(key) { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: KEYS[key] }); },
      /** Hands a file box a file, given as JavaScript: new File([…], 'letter.pdf', { type: … }) */
      choose: (js, file) => ev(`(async () => { const input = ${js}, box = new DataTransfer(); box.items.add(${file}); input.files = box.files;
        input.dispatchEvent(new Event('change', { bubbles: true })); })()`),
      /** Never lets the next `method` request to `url` go out. Returns a function that waits until there was one. */
      async holdBack(method, url) {
        let held = false;
        paused = ({ requestId, request }) => {
          if (held || request.method !== method) cdp('Fetch.continueRequest', { requestId }).catch(() => {}); else held = true;
        };
        await cdp('Fetch.enable', { patterns: [{ urlPattern: url }] });
        return () => until(() => held, `a ${method} to ${url}`);
      },
      /** Waits until nothing has been asked of the server for a moment. */
      quiet: (ms = 300) => until(() => !flying.size && Date.now() - busyAt > ms, 'the page to stop loading', 15000),
      /** Waits until the live feed has brought something like that, whatever the page made of it. */
      hears: (pattern) => until(() => heard.some((frame) => pattern.test(frame)), `${pattern} on the live feed`),
      /** Does `act`, then waits until the live feed has started (again) and the page has caught up. */
      async caughtUp(act, ms = 20000) {
        const started = () => heard.filter((frame) => frame.includes('Subscribed to PostgreSQL')).length, before = started();
        await act();
        await until(() => started() > before, 'the live feed', ms);
        await page.quiet();
      },
      async arrive(act, to) {
        await ev('window.left = document.querySelector(".view") ?? true');
        const come = async () => { await act(); await page.sees('(v => v !== window.left && v?.children.length)(document.querySelector(".view"))'); };
        if (/^#\/(t|ch)\//.test(to)) await page.caughtUp(come); else { await come(); await page.quiet(); }
      },
      goto: (to) => page.arrive(() => ev(`location.hash = ${JSON.stringify(to)}`), to),
      reload: async () => page.arrive(() => cdp('Page.reload'), await ev('location.hash')),
    };

    for (const domain of ['Page', 'Runtime', 'Network']) await cdp(`${domain}.enable`);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    if (touch) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const { data: { session } } = await user.client.auth.getSession();
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: inPage(origin, 'sb-127-auth-token', session) });
    await page.arrive(() => cdp('Page.navigate', { url: `${origin}/${hash}` }), hash);
    return page;
  }

  return {
    open,
    cut: link.cut,
    mend: link.mend,
    async close() {
      await close();
      site.close();
      await link.cut();
    },
  };
}

/** Makes a character for `user` in a chronicle, and sits them down with it at `table`. */
export async function play(user, { chronicle, table, system }, name, data = {}) {
  const id = await rpc(user, 'create_character', { p_chronicle: chronicle, p_name: name, p_source: 'manual',
    p_data: system === 'coc7' ? investigator(data) : sheet({ disciplines: [{ name: 'Presence', rating: 2, powers: [] }], hunger: 1, ...data }) });
  await rpc(user, 'choose_character', { p_table: table, p_character: id });
  return id;
}

/** The sheet of a character, as the database has it. */
export const saved = async (user, id) => (await rows(user, 'characters', (q) => q.eq('id', id)))[0].data;
export const patch = (user, id, path, value) => rpc(user, 'patch_character', { p_id: id, p_path: path, p_value: value });
