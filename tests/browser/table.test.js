// The live table: nothing that happened while the connection was down stays missing, and nothing
// that happens interrupts what someone is typing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, play, saved, patch, until } from './helpers.js';
import { chronicleWith, rpc, rows, wait } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

/** A table with Ana and Ben sitting at it, and what they do there. */
async function night() {
  const world = await chronicleWith(['Ana', 'Ben']);
  const [ana, ben] = world.players;
  return {
    ...world, ana, ben, at: `#/t/${world.table}`,
    isolde: await play(ana, world, 'Isolde'), marcus: await play(ben, world, 'Marcus'),
    say: (who, text) => rpc(who, 'send_message', { p_table: world.table, p_body: text }),
    roll: (who, label, more = {}) => rpc(who, 'roll_pool', { p_table: world.table, p_pool: 4, p_label: label, ...more }),
  };
}
const feed = (text) => `document.querySelector('.feed').innerText.includes(${JSON.stringify(text)})`;

test('what happened while the connection was down arrives when it is back, and the page says it is down', async (t) => {
  const { ana, ben, at, say, roll, st, chronicle } = await night();
  const slip = await say(ben, 'sent by mistake');
  const p = await b.open(t, ana, at);
  await p.sees(feed('sent by mistake'));
  await b.cut();
  const told = p.sees(`document.querySelector('.notices')?.innerText.includes('Connection lost')`).then(() => true, () => false);
  try {
    await say(ben, 'Did anyone hear that?');
    await roll(ben, 'Listening at the door');
    await ben.client.from('messages').delete().eq('id', slip.id);
    const { data: [npc] } = await st.client.from('npcs').insert({ chronicle_id: chronicle, name: 'The Sheriff' }).select();
    await st.client.from('reveals').insert({ chronicle_id: chronicle, npc_id: npc.id, user_id: ana.id, revealed_by: st.id });
  } finally { await p.caughtUp(() => b.mend(), 40000); }
  await p.sees(feed('Did anyone hear that?'));
  await p.sees(feed('Listening at the door'));
  await p.sees(`!${feed('sent by mistake')}`);
  await p.click(`button('Kindred')`);
  await p.sees(`document.querySelector('.side-body').innerText.includes('The Sheriff')`);
  assert.ok(await told, 'the page said that it had lost the connection');
  await p.sees(`!document.querySelector('.notices').innerText.trim()`);
  await say(ben, 'It is quiet again');
  await p.sees(feed('It is quiet again'));
});

test('a tab that slept for a while catches up when it is looked at again', async (t) => {
  const { ana, at } = await night();
  const p = await b.open(t, ana, at);
  await p.ev(`(() => { const clock = Date.now; let hidden = false; window.asleep = 0;
    Date.now = () => clock() + asleep;
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
    window.sleep = (ms) => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); asleep += ms; hidden = false; document.dispatchEvent(new Event('visibilitychange')); }; })()`);
  const loads = async (ms) => {
    const before = p.requests.length;
    await p.ev(`sleep(${ms})`);
    await p.quiet(500);
    return p.requests.slice(before).filter((r) => /rest\/v1\/(rolls|messages)\b/.test(r)).length;
  };
  assert.equal(await loads(5000), 0, 'a glance at another tab costs nothing');
  assert.equal(await loads(25000), 2);
});

test('typing in the dice tray is not interrupted by the sheet, a roll or a message', async (t) => {
  const { st, ana, ben, at, isolde, say, roll } = await night();
  const p = await b.open(t, st, at);
  const label = `document.querySelector('.tray-go input')`;
  await p.click(label);
  await p.type('The Sheriff str');
  await p.ev(`window.box = ${label}`);
  await patch(ana, isolde, ['health'], { superficial: 1, aggravated: 0 });
  await say(ben, 'Look out!');
  await roll(ben, 'Dodge');
  await p.sees(feed('Dodge'));
  await wait(400);
  await p.type('ikes');
  assert.equal(await p.ev(`${label} === box && document.activeElement === box && box.value`), 'The Sheriff strikes');

  const difficulty = `document.querySelector('.tray input[aria-label^="Difficulty"]')`;
  await p.click(difficulty);
  await p.type('1');
  await patch(ana, isolde, ['health'], { superficial: 2, aggravated: 0 });
  await say(ben, 'Again!');
  await p.sees(feed('Again!'));
  await p.type('2');
  assert.equal(await p.ev(`${difficulty}.value`), '12');
});

test('a Difficulty being typed on a roll outlasts the next message, and then Roll still rolls', async (t) => {
  const { st, ben, at, say, roll, table } = await night();
  const first = await roll(ben, 'Breaking the lock');
  const p = await b.open(t, st, at);
  const box = `document.querySelector('.feed .roll input[aria-label="Difficulty"]')`;
  await p.click(box);
  await p.type('1');
  await say(ben, 'Hurry up');
  await p.sees(feed('Hurry up'));
  await p.type('0');
  assert.equal(await p.ev(`${box}.value`), '10');
  await p.click(`button('Roll ')`);
  await until(async () => (await rows(st, 'rolls', (q) => q.eq('id', first.id)))[0].difficulty === 10, 'the Difficulty in the database');
  await until(async () => (await rows(st, 'rolls', (q) => q.eq('table_id', table))).length === 2, "the storyteller's own roll");
});

test('a roll counts the dot that was clicked just before it, and two clicks are one roll', async (t) => {
  const { ana, at, isolde } = await night();
  const p = await b.open(t, ana, at);
  await p.cdp('Network.emulateNetworkConditions', { offline: false, latency: 200, downloadThroughput: -1, uploadThroughput: -1 });
  await p.click(`button('Strength')`);
  await p.click(`document.querySelector('.sheet [aria-label="Strength"] .dot[data-n="5"]')`);
  const { x, y } = await p.middle(`button('Roll 5')`);
  for (const type of ['mousePressed', 'mouseReleased', 'mousePressed', 'mouseReleased']) await p.mouse(type, x, y);
  await p.sees(`all('.feed .roll').length`);
  await p.quiet(600);
  const made = await rows(ana, 'rolls', (q) => q.eq('character_id', isolde));
  assert.deepEqual(made.map((r) => r.regular.length + r.hunger_dice.length), [5]);
  assert.equal((await saved(ana, isolde)).attributes.strength, 5);
});

test('a re-roll that could not be sent can be tried again with the same dice', async (t) => {
  const { ana, at, isolde, roll } = await night();
  await roll(ana, 'Reading the room', { p_character: isolde, p_pool: 6 });
  const p = await b.open(t, ana, at);
  await p.click(`button('🗘 Spend Willpower')`);
  await p.click(`document.querySelector('.feed [data-i="1"]')`);
  await p.click(`document.querySelector('.feed [data-i="2"]')`);
  await p.cdp('Network.setBlockedURLs', { urls: ['*/rpc/willpower_reroll'] });
  await p.click(`button('Re-roll')`);
  await p.sees(`toasts.length`);
  assert.equal(await p.ev(`document.querySelectorAll('.feed .die-selected').length`), 2);
  await p.cdp('Network.setBlockedURLs', { urls: [] });
  await p.click(`button('Re-roll')`);
  await until(async () => (await rows(ana, 'rolls', (q) => q.eq('character_id', isolde))).length === 2, 'the re-roll');
  await p.sees(feed('Re-rolled with Willpower'));
});

test("another chronicle's reveals cost this table nothing", async (t) => {
  const { ana, at } = await night();
  const other = await chronicleWith([]);
  const { data: [npc] } = await other.st.client.from('npcs').insert({ chronicle_id: other.chronicle, name: 'Somebody else' }).select();
  const reveal = async () => (await other.st.client.from('reveals').insert({ chronicle_id: other.chronicle, npc_id: npc.id, table_id: other.table, revealed_by: other.st.id }).select()).data[0].id;
  const p = await b.open(t, ana, at);
  const before = p.requests.length;
  await other.st.client.from('reveals').delete().eq('id', await reveal());
  await wait(1500);
  assert.deepEqual(p.requests.slice(before), []);
});

test('an NPC that is deleted or no longer revealed goes from the table', async (t) => {
  const { st, ana, at, chronicle, table } = await night();
  const { data: [one, two] } = await st.client.from('npcs').insert(['Annabel', 'Critias'].map((name) => ({ chronicle_id: chronicle, name }))).select();
  const { data: reveals } = await st.client.from('reveals').insert([one, two].map((n) => ({ chronicle_id: chronicle, npc_id: n.id, table_id: table, revealed_by: st.id }))).select();
  const p = await b.open(t, ana, at);
  await p.click(`button('Kindred')`);
  const names = `all('.npc-card h3').map((n) => n.textContent).join()`;
  assert.equal(await p.ev(names), 'Annabel,Critias');
  await st.client.from('reveals').delete().eq('id', reveals.find((r) => r.npc_id === one.id).id);
  await p.sees(`${names} === 'Critias'`);
  await st.client.from('npcs').delete().eq('id', two.id);
  await p.sees(`${names} === ''`);
});

test('a player who loses their seat is told, and leaves the table', async (t) => {
  const { st, ana, at, table, chronicle } = await night();
  const p = await b.open(t, ana, at);
  await rpc(st, 'unseat', { p_table: table, p_user: ana.id });
  await p.sees(`location.hash === '#/c/${chronicle}'`);
  assert.ok((await p.ev('toasts')).some((x) => x.includes('no longer seated')));
});
