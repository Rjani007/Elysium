// What keeps the table's feed right while pages of it and single changes arrive in any order, and
// keeps a burst of changes from loading everything over and over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveRows, oneAtATime } from '../../site/js/live.js';

const row = (id, body = '') => ({ id, body });
const shown = (rows) => rows.all().map((r) => r.id + r.body);
const settle = () => new Promise((r) => setImmediate(r));

test('a page brings what was missed and takes away what was deleted', async () => {
  const rows = liveRows(10);
  for (const id of ['a', 'b', 'c']) rows.set(row(id));
  const [a] = rows.all();
  await rows.load(async () => [row('a'), row('c', ' edited'), row('d')]);
  assert.deepEqual(shown(rows), ['a', 'c edited', 'd']);
  assert.equal(rows.all()[0], a, 'an unchanged row stays the same object, so its card is left alone');
});

test('a page is older than what the feed said while it was on its way', async () => {
  const rows = liveRows(10);
  rows.set(row('b'));
  const page = Promise.withResolvers();
  const loading = rows.load(() => page.promise);
  rows.set(row('b', ' edited'));
  rows.set(row('d'));
  rows.delete('c');
  page.resolve([row('a'), row('b'), row('c')]);
  await loading;
  assert.deepEqual(shown(rows), ['a', 'b edited', 'd']);
});

test('a page that could not be loaded changes nothing', async () => {
  const rows = liveRows(10);
  rows.set(row('a'));
  await assert.rejects(rows.load(async () => { throw new Error('offline'); }), /offline/);
  rows.set(row('b'));
  assert.deepEqual(shown(rows), ['a', 'b']);
});

test('only a row that was not there is new, and the oldest make room', () => {
  const rows = liveRows(2);
  assert.equal(rows.set(row('a')), true);
  assert.equal(rows.set(row('a')), false);
  assert.equal(rows.set(row('a', ' edited')), false);
  for (const id of ['b', 'c', 'd', 'e']) rows.set(row(id));
  assert.deepEqual(shown(rows), ['b', 'c', 'd', 'e']);
  assert.equal(rows.has('a'), false);
});

test('a burst of changes costs two loads, and the last one gets an answer newer than itself', async () => {
  const runs = [];
  const load = oneAtATime(() => { runs.push(Promise.withResolvers()); return runs.at(-1).promise; });
  const first = load();
  const rest = [load(), load(), load()];
  assert.ok(load.busy());
  runs[0].resolve('early');
  assert.equal(await first, 'early');
  await settle();
  runs[1].resolve('late');
  assert.deepEqual(await Promise.all(rest), ['late', 'late', 'late']);
  assert.equal(runs.length, 2);
  assert.equal(load.busy(), false);
});

test('a load that fails does not hold up the next', async () => {
  const runs = [];
  const load = oneAtATime(() => { runs.push(Promise.withResolvers()); return runs.at(-1).promise; });
  const first = load(), second = load();
  runs[0].reject(new Error('offline'));
  await assert.rejects(first, /offline/);
  await settle();
  runs[1].resolve('back');
  assert.equal(await second, 'back');
});
