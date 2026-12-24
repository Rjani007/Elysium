// What is typed or clicked on a sheet reaches the database, however quickly its page is left and
// whatever anyone else changes meanwhile.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, play, saved, patch, until } from './helpers.js';
import { chronicleWith, rows, wait } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

/** Ana, alone with the storyteller, and her character. */
async function ana(data) {
  const world = await chronicleWith(['Ana']);
  const me = world.players[0];
  const id = await play(me, world, 'Isolde', data);
  return { ...world, me, id, sheet: `#/ch/${id}`, now: () => saved(me, id) };
}
const disciplines = `all('.disc-edit input[aria-label="Discipline name"]')`;
const rated = (d) => d.disciplines.map((x) => `${x.name} ${x.rating}`);

test('text is kept when Tab is pressed straight after it', async (t) => {
  const { me, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  await p.click(`field('Concept')`);
  await p.type('Torch singer');
  await p.key('Tab');
  await until(async () => (await now()).concept === 'Torch singer', 'the Concept in the database');
  await p.quiet();
  assert.equal(await p.ev(`field('Concept').value`), 'Torch singer');
  assert.deepEqual(await p.ev('toasts'), [], 'and nothing went wrong');
});

test('text is kept when the page is left straight after it', async (t) => {
  const { me, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  await p.click(`field('Desire')`);
  await p.type('One more encore');
  await p.goto('#/');
  await until(async () => (await now()).desire === 'One more encore', 'the Desire in the database');
});

test('text is kept when the page is reloaded straight after it', async (t) => {
  const { me, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  await p.click(`field('Sire')`);
  await p.type('Lucien');
  await p.reload();
  await until(async () => (await now()).sire === 'Lucien', 'the Sire in the database');
  await p.sees(`field('Sire').value === 'Lucien'`);
});

test('numbers are kept too, and Tab goes on to the next one', async (t) => {
  const { me, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  const over = (label) => p.ev(`(() => { const box = field('${label}'); box.focus(); box.select(); })()`);
  await over('Total');
  await p.type('15');
  await p.key('Tab');
  await wait(100);
  await p.type('6');
  await p.key('Tab');
  await until(async () => { const { xp } = await now(); return xp.total === 15 && xp.spent === 6; }, 'both numbers in the database');
  assert.ok(await p.ev(`document.querySelector('.sheet').innerText.includes('9 XP to spend')`));
  await over('Total');
  await p.type('27');
  await p.reload();
  await until(async () => (await now()).xp.total === 27, 'the number typed before the reload');
  await over('Generation');
  await p.type('99');
  await p.key('Tab');
  await until(async () => (await now()).generation === 16, 'the number within its limits');
  assert.equal(await p.ev(`field('Generation').value`), '16');
});

test("a Discipline being typed survives someone else's change to the sheet", async (t) => {
  const { me, st, id, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  await p.click(`button('+ Discipline')`);
  await p.quiet();
  await p.click(`${disciplines}.at(-1)`);
  await p.type('Celer');
  await patch(st, id, ['hunger'], 3);
  await p.hears(/hunger\W+3\b/);
  await p.type('ity');
  await patch(st, id, ['hunger'], 4);
  await p.hears(/hunger\W+4\b/);
  await p.click(`document.querySelector('.sheet h3')`); // away from every field, which is when the sheet may be drawn again
  await until(async () => rated(await now()).join() === 'Presence 2,Celerity 1', 'the new row in the database');
  assert.deepEqual(await p.ev(`${disciplines}.map((x) => x.value)`), ['Presence', 'Celerity']);
  await p.click(`document.querySelector('.disc-edit .dot[data-n="3"]')`);
  await until(async () => rated(await now()).join() === 'Presence 3,Celerity 1', 'the next edit, with nothing lost');
  assert.equal((await now()).hunger, 4);
  await p.sees(`document.querySelector('.sheet [aria-label="Hunger"]').getAttribute('aria-valuenow') === '4'`);
});

test('a list that a player and the storyteller change at once keeps what both did', async (t) => {
  const { me, st, sheet, now } = await ana();
  const [player, storyteller] = await Promise.all([b.open(t, me, sheet), b.open(t, st, sheet)]);
  await player.click(`button('+ Discipline')`);
  await storyteller.sees(`${disciplines}.length === 2`);
  await player.quiet();
  await player.click(`${disciplines}.at(-1)`);
  await player.type('Auspex');
  await storyteller.click(`document.querySelector('.disc-edit .dot[data-n="4"]')`);
  await player.key('Tab');
  await until(async () => rated(await now()).join() === 'Presence 4,Auspex 1', 'both changes in the database');
  await wait(1000);
  assert.equal(rated(await now()).join(), 'Presence 4,Auspex 1', 'and they stay there');
  for (const p of [player, storyteller]) assert.deepEqual(await p.ev(`${disciplines}.map((x) => x.value)`), ['Presence', 'Auspex']);
});

test('quick clicks never make the sheet jump back', async (t) => {
  const { me, sheet, now } = await ana({ skills: {} });
  const p = await b.open(t, me, sheet);
  await p.cdp('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 });
  const wanted = { Athletics: 3, Craft: 2, Stealth: 4, Firearms: 1, Larceny: 2, Drive: 3 };
  await p.ev(`(() => { const read = () => ${JSON.stringify(Object.keys(wanted))}.map((s) => Number(document.querySelector('.sheet [aria-label="' + s + '"]').getAttribute('aria-valuenow')));
    window.last = read(); window.backwards = [];
    new MutationObserver(() => { const now = read(); if (now.some((n, i) => n < last[i])) backwards.push(last + ' then ' + now); last = now; }).observe(document.querySelector('.sheet'), { childList: true, subtree: true, attributes: true }); })()`);
  for (const [skill, n] of Object.entries(wanted)) await p.click(`document.querySelector('.sheet [aria-label="${skill}"] .dot[data-n="${n}"]')`);
  await until(async () => { const { skills } = await now(); return Object.keys(wanted).every((k) => skills[k] === wanted[k]); }, 'the clicks to be saved');
  await wait(1200); // the changes come back on the live feed
  await p.quiet();
  assert.deepEqual(await p.ev('backwards'), []);
  assert.deepEqual(await p.ev('last'), Object.values(wanted));
});

test('with the connection down, an edit is kept, says so, and is saved once it is back', async (t) => {
  const { me, sheet, now } = await ana();
  const p = await b.open(t, me, sheet);
  await b.cut();
  try {
    await p.click(`field('Concept')`);
    await p.type('Torch singer');
    await p.key('Tab');
    await p.sees(`document.querySelector('.notices')?.innerText.includes('Your changes to Isolde are kept here')`);
    await p.cdp('Page.reload');
    await until(() => p.asked.includes('beforeunload'), 'the page to ask before it closes');
  } finally { await b.mend(); }
  await until(async () => (await now()).concept === 'Torch singer', 'the Concept in the database', 15000);
  assert.equal(await p.ev(`field('Concept').value`), 'Torch singer');
  await p.sees(`!document.querySelector('.notices')?.innerText.trim()`, 15000);
});

test('renaming a character with a long sheet leaves the sheet on the screen', async (t) => {
  // the live feed leaves out a long value that didn't change
  const history = Array.from({ length: 1500 }, () => Math.random().toString(36).slice(2)).join(' ');
  const { me, st, id, sheet } = await ana({ concept: 'Archivist', history });
  const p = await b.open(t, me, sheet);
  const { error } = await st.client.from('characters').update({ name: 'Isolde the Elder' }).eq('id', id);
  assert.equal(error, null);
  await p.sees(`document.querySelector('h1').textContent === 'Isolde the Elder'`);
  assert.equal(await p.ev(`field('Concept').value`), 'Archivist');
  await p.click(`field('Desire')`);
  await p.type('Silence');
  await p.key('Tab');
  await until(async () => (await rows(me, 'characters', (q) => q.eq('id', id)))[0].data.desire === 'Silence', 'the next edit');
});
