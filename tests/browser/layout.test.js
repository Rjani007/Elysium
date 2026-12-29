// Everything there is to press can be seen and hit, on a wide screen and on a phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, play, patch } from './helpers.js';
import { chronicleWith } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

const resize = (p, width, height = 900) => p.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
/** What of `css` sticks out of the `box` it is in, or off the screen. */
const cutOff = (p, css, box) => p.ev(`all(${JSON.stringify(css)}).filter((n) => {
  const r = n.getBoundingClientRect(), a = n.closest(${JSON.stringify(box)}).getBoundingClientRect();
  return r.left < a.left - 1 || r.right > a.right + 1 || r.right > innerWidth + 1;
}).map((n) => n.textContent)`);
const sideways = (p) => p.ev('document.documentElement.scrollWidth > innerWidth');
/** What of `css` is too small for a finger: how far from its middle a tap still lands on it. */
const tooSmall = (p, css) => p.ev(`all(${JSON.stringify(css)}).map((n) => {
  n.scrollIntoView({ block: 'center' });
  const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  const reach = (dx, dy) => { let i = 0; while (i < 40 && document.elementFromPoint(x + dx * i, y + dy * i) === n) i += .5; return i; };
  const wide = reach(1, 0) + reach(-1, 0), high = reach(0, 1) + reach(0, -1);
  return wide >= 24 && high >= 24 ? null : (n.getAttribute('aria-label') ?? n.parentNode.getAttribute('aria-label')) + ' ' + wide + ' x ' + high;
}).filter(Boolean)`);

test('every tab beside the table can be read and pressed, however wide the window', async (t) => {
  const { st, table } = await chronicleWith(['Ana']);
  const p = await b.open(t, st, `#/t/${table}`);
  for (const width of [1120, 1280, 1366, 1440, 1536, 1680, 1920, 2560]) {
    await resize(p, width);
    assert.deepEqual(await cutOff(p, '.pane-side .tabs button', '.tabs'), [], `at ${width} pixels`);
  }
  await p.click(`button('Music')`);
  await p.sees(`document.querySelector('.side-body').innerText.includes('Nothing playing')`);
});

test('a chronicle keeps its tabs, and "Open table" its card, at every width', async (t) => {
  const { st, chronicle, table } = await chronicleWith(['Ana']);
  await st.client.from('game_tables').update({ name: 'The Anarch table of the Rack' }).eq('id', table);
  const p = await b.open(t, st, `#/c/${chronicle}`);
  const out = [];
  for (const width of [390, 768, 1280, 1440, 1920]) {
    await resize(p, width);
    for (const text of [...await cutOff(p, '.card a.btn', '.card'), ...await cutOff(p, '.page > .tabs a', '.tabs')]) out.push(`${text} at ${width}`);
    if (await sideways(p)) out.push(`the page at ${width}`);
  }
  assert.deepEqual(out, []);
});

test('on a touch screen every dot, box and button on the sheet is big enough for a finger', async (t) => {
  const world = await chronicleWith(['Ana']);
  const [ana] = world.players;
  const id = await play(ana, world, 'Donna', { bloodPotency: 2 });
  await patch(ana, id, ['stains'], 2);
  await patch(ana, id, ['advantages'], [{ name: 'Resources', dots: 3, flaw: false, desc: 'A gallery downtown' }]);
  for (const [width, height] of [[360, 740], [820, 1180]]) {
    const p = await b.open(t, ana, `#/ch/${id}`, { width, height, touch: true });
    const small = await tooSmall(p, '.sheet .dot, .sheet button.box, .sheet .stepper button');
    assert.deepEqual(small.slice(0, 5), [], `${small.length} too small at ${width} pixels`);
    assert.equal(await p.ev(`new Set([...document.querySelector('.humanity').children].map((n) => Math.round(n.getBoundingClientRect().top))).size`), 1, 'the ten Humanity boxes are in one row');
    assert.deepEqual(await p.ev(`all('.adv-edit input:not([type=checkbox])').map((n) => n.scrollWidth <= n.clientWidth)`), [true, true], "an advantage's name and note can be read");
    assert.equal(await sideways(p), false);
  }
});

test("an investigator's sheet and dice fit a phone, and every control is big enough to tap", async (t) => {
  const world = await chronicleWith(['Ana'], 'coc7');
  const [ana] = world.players;
  const id = await play(ana, world, 'Gladys Pruitt');
  const phone = { width: 360, height: 740, touch: true };
  const p = await b.open(t, ana, `#/ch/${id}`, phone);
  assert.equal(await sideways(p), false, 'the sheet');
  assert.deepEqual(await tooSmall(p, '.sheet button.box, .sheet .stepper button'), []);

  const table = await b.open(t, ana, `#/t/${world.table}`, phone);
  const within = () => table.ev(`all('.tray, .tray *').filter((n) => n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.outerHTML.slice(0, 80))`);
  for (const mode of ['Check', 'Sanity', 'Damage & dice', 'Development']) {
    await table.click(`all('.tray-modes button').find((n) => n.textContent === '${mode}')`);
    assert.deepEqual(await within(), [], mode);
  }
  await table.click(`button('Sheet')`);
  await table.click(`button('Firearms (Rifle/Shotgun)')`); // the longest name there is
  assert.deepEqual(await tooSmall(table, '.sheet button.box, .sheet .stepper button'), []);
  await table.click(`button('Feed')`);
  await table.sees(`all('.btn-roll')[0]?.textContent.startsWith('Roll Firearms (Rifle/Shotgun)')`);
  assert.deepEqual(await within(), [], 'with a long name on the button');
});
