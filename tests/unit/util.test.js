// The small helpers the pages lean on, and the setup guide's list of migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { same, ifChanged, nth } from '../../site/js/util.js';
import { parsePools } from '../../site/js/v5.js';

test('two values are the same when they hold the same, whatever order their keys are in', () => {
  assert.ok(same({ a: 1, b: [{ c: null }] }, { b: [{ c: null }], a: 1 }));
  for (const [a, b] of [[{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: 1, b: 2 }], [{ a: undefined }, { b: undefined }], [[1, 2], [2, 1]], [[], {}], [null, {}], [0, '0'], [undefined, null]]) {
    assert.ok(!same(a, b), JSON.stringify([a, b]));
    assert.ok(!same(b, a), JSON.stringify([b, a]));
  }
});

test('a part of the page is drawn again only when what it shows has changed', () => {
  let name = 'Ana', drawn = 0;
  const draw = ifChanged(() => [name], () => { drawn++; });
  draw(); draw();
  assert.equal(drawn, 1);
  name = 'Ben';
  draw(); draw();
  assert.equal(drawn, 2);
});

test('ordinal numbers', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 16, 21, 22, 103].map(nth), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '16th', '21st', '22nd', '103rd']);
});

test('NPC dice pools are read however they are written, and what cannot be read is said', () => {
  const read = (text) => { const { pools, unread } = parsePools(text); return [pools.map((p) => `${p.label} ${p.dice}`), unread]; };
  assert.deepEqual(read('Physical: 8\nMental 5\nStealth - 9\nSocial = 6 dice\n\n  Dominate – 7d  '), [['Physical 8', 'Mental 5', 'Stealth 9', 'Social 6', 'Dominate 7'], []]);
  assert.deepEqual(read('Strength + Brawl: 9\nBlood Potency 2: 4'), [['Strength + Brawl 9', 'Blood Potency 2 4'], []]);
  assert.deepEqual(read('Shooting nine\n8\nPhysical: 0\nPhysical: 31\nPhysical: 100\nPhysical:'), [[], ['Shooting nine', '8', 'Physical: 0', 'Physical: 31', 'Physical: 100', 'Physical:']]);
  assert.deepEqual(read(''), [[], []]);
});

test('the setup guide names every migration, in the order they are applied', () => {
  const root = new URL('../../', import.meta.url);
  const files = readdirSync(new URL('supabase/migrations', root)).filter((f) => f.endsWith('.sql')).sort();
  const guide = readFileSync(new URL('SETUP.md', root), 'utf8');
  assert.deepEqual([...guide.matchAll(/\b\d{14}_\w+\.sql/g)].map((m) => m[0]), files);
});
