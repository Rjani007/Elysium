// The character creator in both games: missing answers, the saved draft and the finished character.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, until } from './helpers.js';
import { chronicleWith, rows } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

const text = (css) => `document.querySelector(${JSON.stringify(css)}).innerText`;
const heading = text('.wiz-body h2');
const made = (who, chronicle) => rows(who, 'characters', (q) => q.eq('chronicle_id', chronicle));

test('Vampire: steps say what is missing, and the draft survives a reload', async (t) => {
  const { players: [ana], chronicle } = await chronicleWith(['Ana']);
  const p = await b.open(t, ana, `#/c/${chronicle}/characters`);
  await p.click(`button('+ Create a character')`);
  await p.sees(`${heading} === 'Clan'`);
  await p.click(`button('Next')`);
  await p.sees(`!document.querySelector('.creator-error').hidden`);
  assert.equal(await p.ev(heading), 'Clan', 'no way on without a clan');
  await p.click(`all('.choice-card').find((n) => n.innerText.startsWith('Brujah'))`);
  await p.sees(`document.querySelector('.creator-error').hidden`);
  await p.click(`button('Next')`);
  await p.sees(`${heading} === 'Attributes'`);
  await p.click(`all('.wiz-step').find((n) => n.innerText.includes('Disciplines'))`);
  await p.sees(`${text('.creator-error')} && ${heading} === 'Attributes'`); // earlier steps have to be answered first

  await p.reload();
  await p.sees(`${heading} === 'Attributes'`);
  assert.match(await p.ev(text('.creator-summary')), /Brujah/);
  await p.click(`button('Keep the draft and leave')`);
  await p.click(`button('Continue your new character')`);
  await p.sees(`${heading} === 'Attributes'`);
  assert.deepEqual(await made(ana, chronicle), [], 'nothing is made before the last step');

  await p.click(`button('Throw the draft away')`);
  await p.click(`button('Throw it away')`);
  await p.sees(`button('+ Create a character')`);
});

test('Vampire: "Build one for me" creates one character even if the reply is lost', async (t) => {
  const { players: [ana], chronicle } = await chronicleWith(['Ana']);
  const p = await b.open(t, ana, `#/c/${chronicle}/create`);
  await p.click(`button('🎲 Build one for me')`);
  await p.sees(`${heading} === 'Review'`);
  const shown = await p.ev(`(() => { const s = document.querySelector('.v5-preview .sheet');
    return { name: ${text('.creator-summary h2')}, dots: s.querySelectorAll('.dot.on, .dot.filled').length, inputs: [...s.querySelectorAll('input')].map((n) => n.value).join('|') }; })()`);
  // the character is created, but the reply never arrives
  await p.ev(`(() => { const real = window.fetch; let lost = false;
    window.fetch = async (...args) => { const answer = await real(...args); if (!lost && String(args[0]).includes('create_character')) { lost = true; throw new TypeError('Failed to fetch'); } return answer; }; })()`);
  await p.click(`button('Create the character')`);
  await p.sees(`${text('.creator-error')}.includes('Your draft is still here')`);
  assert.equal((await made(ana, chronicle)).length, 1);
  await p.click(`button('Create the character')`);
  await p.sees(`location.hash.startsWith('#/ch/') && !document.querySelector('.creator-page') && document.querySelector('.sheet')`);
  const all = await made(ana, chronicle);
  assert.equal(all.length, 1, 'the second press found the first one');
  assert.deepEqual([all[0].name, all[0].source, all[0].system, all[0].owner_id], [shown.name, 'creator', 'vtm5', ana.id]);
  assert.equal(await p.ev(`[...document.querySelectorAll('.sheet input')].map((n) => n.value).join('|')`), shown.inputs, 'the sheet is the one the review showed');
  await p.sees(`document.body.innerText.includes('Made with the character creator')`);
  await p.goto(`#/c/${chronicle}/characters`);
  await p.sees(`button('+ Create a character')`); // the draft is gone
});

test('Call of Cthulhu: a Keeper creates an investigator for a player', async (t) => {
  const { st, players: [ana], chronicle } = await chronicleWith(['Ana'], 'coc7');
  const p = await b.open(t, st, `#/c/${chronicle}/create`);
  await p.sees(`${heading} === 'Investigator'`);
  await p.ev(`(() => { const pick = all('.creator-draft-bar select')[0]; pick.value = ${JSON.stringify(ana.id)}; pick.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await p.click(`field('Name')`);
  await p.type('Gladys Pruitt');
  await p.click(`button('Next')`);
  await p.sees(`${heading} === 'Characteristics'`);
  await p.click(`button('Next')`);
  await p.sees(`!document.querySelector('.creator-error').hidden`);
  await p.click(`button('🎲 Place them for me')`);
  await p.click(`button('Next')`);
  await p.sees(`${heading} === 'Occupation'`);
  await p.click(`all('.choice-card').find((n) => n.innerText.startsWith('Journalist'))`);
  await p.click(`button('Next')`);
  await p.sees(`${heading} === 'Occupation skills'`);
  await p.click(`button('🎲 Spend the points for me')`);
  await p.click(`button('Next')`);
  await p.sees(`${heading} === 'Personal interests'`);
  await p.click(`button('🎲 Choose for me')`);
  for (const step of ['Money & gear', 'Backstory', 'Review']) { await p.click(`button('Next')`); await p.sees(`${heading} === ${JSON.stringify(step)}`); }
  await p.click(`button('Create the character')`);
  await p.sees(`location.hash.startsWith('#/ch/')`);
  const [one, ...more] = await made(st, chronicle);
  assert.equal(more.length, 0);
  assert.deepEqual([one.name, one.owner_id, one.system, one.source, one.data.occupation.name], ['Gladys Pruitt', ana.id, 'coc7', 'creator', 'Journalist']);
  const spent = one.data.skills.filter((s) => s.occupational);
  assert.ok(spent.length >= 9, 'eight occupation skills and Credit Rating');
  assert.equal(await until(async () => (await made(ana, chronicle)).length, "the player's own list"), 1);
});

test('both creators fit a phone screen', async (t) => {
  for (const system of ['vtm5', 'coc7']) {
    const { players: [ana], chronicle } = await chronicleWith(['Ana'], system);
    const p = await b.open(t, ana, `#/c/${chronicle}/create`, { width: 360, height: 740, touch: true });
    const wide = [];
    const look = async () => { if (await p.ev('document.documentElement.scrollWidth > innerWidth')) wide.push(`${system}: ${await p.ev(heading)}`); };
    await look();
    await p.click(`button('🎲 Build one for me')`);
    await p.sees(`${heading} === 'Review'`);
    await look();
    assert.deepEqual(wide, [], 'nothing sticks out sideways'); // a page that is too wide shifts under the clicks below
    const steps = await p.ev(`all('.wiz-step').length`);
    for (let i = 1; i < steps; i++) { await p.click(`button('← Back')`); await look(); }
    assert.deepEqual(wide, [], 'nothing sticks out sideways');
    assert.equal(await p.ev(`button('← Back').disabled`), true, 'back at the first step');
  }
});
