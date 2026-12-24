// The queue between a sheet on the screen and the database: nothing typed is lost, and what
// two people change at once ends up with both changes in it. The "database" here is a stand-in
// that answers when the test says so; the clock is the test's too.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { saveQueue, mergeRows } from '../../site/js/savequeue.js';

const START = { hunger: 1, concept: '', attributes: { strength: 2, wits: 2 }, health: { superficial: 0, aggravated: 0 }, disciplines: [{ name: 'Presence', rating: 3 }] };
const settle = () => new Promise((r) => setImmediate(r));
const wait = async (ms) => { mock.timers.tick(ms); await settle(); };
const unreachable = () => Object.assign(new Error('Could not reach the server.'), { temporary: true, offline: true });

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

/** A sheet in a database, and a queue editing it. `held` keeps answers back until answer(). */
function table(data = START) {
  const t = { row: structuredClone(data), sent: [], held: null, down: false, refuse: null, refusals: [], shown: [] };
  const put = (path, value) => {
    const next = structuredClone(t.row);
    if (path.length === 1) next[path[0]] = value; else (next[path[0]] ??= {})[path[1]] = value;
    t.row = next;
    return structuredClone(next);
  };
  t.others = (path, value) => put(path, value); // someone else's change, committed at once
  t.answer = async () => { const now = t.held; t.held = []; for (const go of now) go(); await settle(); };
  t.queue = saveQueue(structuredClone(data), {
    send: async (path, value) => {
      t.sent.push([path.join('.'), structuredClone(value)]);
      if (t.down) throw unreachable();
      if (t.refuse) throw new Error(t.refuse);
      if (t.held) await new Promise((r) => t.held.push(r));
      return put(path, value);
    },
    onRefused: (err) => t.refusals.push(err.message),
  });
  t.queue.onData = (_, keys) => t.shown.push([...keys].sort().join(' '));
  return t;
}

test('typing shows at once and is saved after a pause, with the last value', async () => {
  const t = table();
  t.queue.edit(['concept'], 'Sm', 700);
  assert.equal(t.queue.data.concept, 'Sm');
  await wait(400);
  t.queue.edit(['concept'], 'Smuggler', 700);
  await wait(699);
  assert.deepEqual(t.sent, [], 'still typing');
  await wait(1);
  assert.deepEqual(t.sent, [['concept', 'Smuggler']]);
  assert.equal(t.row.concept, 'Smuggler');
});

test('leaving a field inside the pause saves what was typed', async () => {
  const t = table();
  t.queue.edit(['concept'], 'Smuggler', 700);
  await t.queue.flush();
  assert.deepEqual(t.sent, [['concept', 'Smuggler']], 'the value goes with it, once');
  assert.equal(t.row.concept, 'Smuggler');
  await wait(5000);
  assert.equal(t.sent.length, 1);
});

test('someone who never stops typing is still saved', async () => {
  const t = table();
  let text = '';
  for (let i = 0; i < 30; i++) { text += 'x'; t.queue.edit(['concept'], text, 700); await wait(300); }
  assert.ok(t.sent.length >= 1, 'nine seconds of typing were saved at least once');
});

test("someone else's change leaves a list being typed in alone", async () => {
  const t = table();
  const rows = [{ name: 'Presence', rating: 3 }, { name: '', rating: 1 }];
  t.queue.edit(['disciplines'], rows, 900);
  t.queue.arrived(t.others(['hunger'], 4));
  assert.equal(t.queue.data.hunger, 4, 'their change shows');
  assert.deepEqual(t.queue.data.disciplines, rows, 'the new row is still there');
  assert.deepEqual(t.shown, ['hunger'], 'only Hunger needs redrawing');
  rows[1].name = 'Auspex';
  t.queue.edit(['disciplines'], rows, 900);
  await wait(900);
  assert.deepEqual(t.row.disciplines.map((d) => d.name), ['Presence', 'Auspex']);
  assert.equal(t.row.hunger, 4);
});

test('a list changed on both sides keeps both changes', async () => {
  const t = table();
  t.queue.edit(['disciplines'], [{ name: 'Presence', rating: 3 }, { name: 'Auspex', rating: 1 }], 900);
  t.queue.arrived(t.others(['disciplines'], [{ name: 'Presence', rating: 4 }, { name: 'Dominate', rating: 2 }]));
  const both = ['Presence 4', 'Dominate 2', 'Auspex 1'];
  const names = (d) => d.disciplines.map((x) => `${x.name} ${x.rating}`);
  assert.deepEqual(names(t.queue.data), both);
  await wait(1);
  assert.deepEqual(names(t.row), both, 'and both are saved');
});

test('their row survives when it lands while this one is on its way', async () => {
  const t = table();
  t.held = [];
  t.queue.edit(['disciplines'], [...START.disciplines, { name: 'Auspex', rating: 1 }]);
  t.queue.arrived(t.others(['disciplines'], [...START.disciplines, { name: 'Dominate', rating: 2 }]));
  await t.answer(); // ours lands on top of theirs, without their row
  t.queue.arrived(structuredClone(t.row));
  await wait(1);
  await t.answer(); // so the list with both goes after it
  t.queue.arrived(structuredClone(t.row));
  assert.deepEqual(t.row.disciplines.map((d) => d.name).sort(), ['Auspex', 'Dominate', 'Presence']);
  assert.deepEqual(t.queue.data, t.row);
});

test('merging rows: changed, added and removed on either side', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => ({ name, n: 1 }));
  const b2 = { name: 'b', n: 2 }, b3 = { name: 'b', n: 3 };
  assert.deepEqual(mergeRows([a, b], [a, b, c], [a, b2]), [a, b2, c], 'their change, my addition');
  assert.deepEqual(mergeRows([a, b], [a, b3], [a, b2]), [a, b3], 'both changed one row: mine stays');
  assert.deepEqual(mergeRows([a, b], [a, b, c], [a, b, d]), [a, b, d, c], 'both added');
  assert.deepEqual(mergeRows([a], [a, c], [a, c, d]), [a, c, d], 'the same row is added once');
  assert.deepEqual(mergeRows([a, b], [a, b, c], [b]), [b, c], 'they removed one, I added one');
  assert.deepEqual(mergeRows([a, b], [b], [a, b, d]), [b, d], 'I removed one, they added one');
  assert.deepEqual(mergeRows([a, b], [a, b3], [b]), [b3], 'they removed one, I changed another');
  assert.deepEqual(mergeRows([a, b], [a, b, c], [a, b]), [a, b, c], 'nothing changed there');
});

test('a value changed again during its save is sent after it, never before', async () => {
  const t = table();
  t.held = [];
  t.queue.edit(['attributes', 'strength'], 3);
  t.queue.edit(['attributes', 'strength'], 4);
  t.queue.edit(['hunger'], 2); // another field doesn't have to wait
  assert.deepEqual(t.sent, [['attributes.strength', 3], ['hunger', 2]]);
  await t.answer();
  await wait(1);
  assert.deepEqual(t.sent.at(-1), ['attributes.strength', 4]);
  await t.answer();
  assert.equal(t.row.attributes.strength, 4);
});

test('your own clicks coming back late never make a value jump back', async () => {
  const t = table();
  const back = [];
  for (const n of [3, 4, 3]) { t.queue.edit(['attributes', 'strength'], n); await settle(); back.push(structuredClone(t.row)); }
  for (const sheet of back) { t.queue.arrived(sheet); assert.equal(t.queue.data.attributes.strength, 3); }
  assert.deepEqual(t.shown, [], 'nothing on the page had to change');
  assert.ok(t.queue.idle, 'all of them seen back');
  t.queue.arrived(t.others(['attributes', 'strength'], 5));
  assert.equal(t.queue.data.attributes.strength, 5, "and after that, someone else's change shows");
});

test('the live feed may be quicker than the answer', async () => {
  const t = table();
  t.held = [];
  t.queue.edit(['hunger'], 3);
  t.queue.arrived({ ...START, hunger: 3 });
  await t.answer();
  assert.ok(t.queue.idle);
  t.queue.arrived(t.others(['hunger'], 5));
  assert.equal(t.queue.data.hunger, 5);
});

test('a save that never comes back on the live feed still counts', async () => {
  const t = table();
  t.queue.edit(['hunger'], 3);
  await settle();
  assert.ok(!t.queue.idle);
  await wait(10000);
  assert.ok(t.queue.idle);
  assert.equal(t.queue.data.hunger, 3);
  assert.deepEqual(t.shown, []);
});

test('with the connection down, edits are kept and tried again until they arrive', async () => {
  const t = table();
  t.down = true;
  t.queue.edit(['concept'], 'Smuggler', 700);
  t.queue.edit(['hunger'], 2);
  await wait(700);
  assert.ok(t.queue.trouble.offline);
  assert.equal(t.queue.data.concept, 'Smuggler');
  const tries = t.sent.length;
  await wait(1000);
  assert.equal(t.sent.length, tries, 'not hammering');
  for (let i = 0; i < 20; i++) await wait(2000);
  assert.ok(t.sent.length > tries, 'but trying');
  assert.ok(t.sent.length < tries + 14, `with longer and longer pauses (${t.sent.length - tries} tries in 40 s)`);
  t.down = false;
  t.queue.retry(); // the browser says it is online again
  await wait(1);
  assert.equal(t.queue.trouble, null);
  assert.equal(t.row.concept, 'Smuggler');
  assert.equal(t.row.hunger, 2);
});

test('what the database refuses: a dot goes back, typed text stays to be corrected', async () => {
  const t = table();
  t.refuse = 'sheet field concept must be text';
  t.queue.edit(['hunger'], 5);
  t.queue.edit(['concept'], 'far too long');
  await settle();
  assert.equal(t.refusals.length, 2);
  assert.equal(t.queue.data.hunger, 1);
  assert.equal(t.queue.data.concept, 'far too long');
  assert.ok(t.queue.trouble && !t.queue.trouble.temporary, 'and it still counts as unsaved');
  await wait(60000);
  assert.equal(t.sent.length, 2, 'not sent again as it is');
  t.refuse = null;
  t.queue.edit(['concept'], 'shorter');
  await settle();
  assert.equal(t.row.concept, 'shorter');
  assert.equal(t.queue.trouble, null);
});

test('a page that is closing hands over everything at once, also what is on its way', async () => {
  const t = table();
  t.held = [];
  t.queue.edit(['hunger'], 3);
  t.queue.edit(['concept'], 'Smuggler', 700);
  t.queue.leave();
  assert.deepEqual(t.sent, [['hunger', 3], ['hunger', 3], ['concept', 'Smuggler']]);
  t.queue.leave(); // closing and going to the background are two events
  assert.equal(t.sent.length, 3);
  await t.answer(); // a tab that was only hidden lives on
  assert.equal(t.queue.data.hunger, 3);
  assert.equal(t.queue.trouble, null);
});

test('a sheet loaded again holds what was saved before it was asked for', async () => {
  const t = table();
  t.queue.edit(['hunger'], 3);
  t.queue.edit(['disciplines'], [...START.disciplines, { name: 'Auspex', rating: 1 }]);
  await settle();
  await wait(50);
  // meanwhile, unseen: a storyteller set Hunger and added a row after ours
  t.others(['hunger'], 5);
  t.others(['disciplines'], [...t.row.disciplines, { name: 'Dominate', rating: 2 }]);
  t.queue.edit(['concept'], 'typed just now', 700);
  t.queue.arrived(structuredClone(t.row), Date.now());
  assert.equal(t.queue.data.hunger, 5);
  assert.deepEqual(t.queue.data.disciplines.map((d) => d.name), ['Presence', 'Auspex', 'Dominate']);
  assert.equal(t.queue.data.concept, 'typed just now', 'what is still waiting stays on top');
  assert.equal(t.sent.length, 2, 'nothing needed sending again');
});

test('a sheet loaded again leaves out nothing saved while it was loading', async () => {
  const t = table();
  const asked = Date.now(), page = structuredClone(t.row);
  await wait(20);
  t.queue.edit(['hunger'], 3);
  await settle();
  t.queue.arrived(page, asked);
  assert.equal(t.queue.data.hunger, 3);
});

test('replacing the whole sheet drops edits that were to the old one', async () => {
  const t = table();
  t.queue.edit(['concept'], 'old idea', 700);
  t.queue.replaced({ ...START, concept: 'from the file' });
  assert.equal(t.queue.data.concept, 'from the file');
  await wait(5000);
  assert.deepEqual(t.sent, []);
});
