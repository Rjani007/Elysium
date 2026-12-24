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
  const id = await play(ana, world, 'Isolde', { bloodPotency: 2 });
  await patch(ana, id, ['stains'], 2);
  await patch(ana, id, ['advantages'], [{ name: 'Resources', dots: 3, flaw: false, desc: 'A gallery downtown' }]);
  for (const [width, height] of [[360, 740], [820, 1180]]) {
    const p = await b.open(t, ana, `#/ch/${id}`, { width, height, touch: true });
    // the area that answers: how far from its middle a tap still lands on it
    const small = await p.ev(`all('.sheet .dot, .sheet button.box, .sheet .stepper button').map((n) => {
      n.scrollIntoView({ block: 'center' });
      const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      const reach = (dx, dy) => { let i = 0; while (i < 40 && document.elementFromPoint(x + dx * i, y + dy * i) === n) i += .5; return i; };
      const wide = reach(1, 0) + reach(-1, 0), high = reach(0, 1) + reach(0, -1);
      return wide >= 24 && high >= 24 ? null : (n.getAttribute('aria-label') ?? n.parentNode.getAttribute('aria-label')) + ' ' + wide + ' x ' + high;
    }).filter(Boolean)`);
    assert.deepEqual(small.slice(0, 5), [], `${small.length} too small at ${width} pixels`);
    assert.equal(await p.ev(`new Set([...document.querySelector('.humanity').children].map((n) => Math.round(n.getBoundingClientRect().top))).size`), 1, 'the ten Humanity boxes are in one row');
    assert.deepEqual(await p.ev(`all('.adv-edit input:not([type=checkbox])').map((n) => n.scrollWidth <= n.clientWidth)`), [true, true], "an advantage's name and note can be read");
    assert.equal(await sideways(p), false);
  }
});
