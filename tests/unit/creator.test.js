// The creators copied from MundusMaker (scripts/mundus.js): the copies match, hold no rules text,
// and build characters that fit this site's sheets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { copies, MUNDUS } from '../../scripts/mundus.js';
import { fromCreator } from '../../site/js/importers.js';
import { setCatalog } from '../../site/js/coc.js';
import { makeRng } from '../../site/js/mundus/util.js';
import * as C from '../../site/js/mundus/sheets/cocrules.js';
import * as V from '../../site/js/mundus/sheets/vtmrules.js';
import { autoKindred } from '../../site/js/mundus/sheets/vtmauto.js';

const file = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const coc7 = JSON.parse(file('site/data/coc7.json')), vtm5 = JSON.parse(file('site/data/vtm5.json'));
setCatalog(coc7);

test('the copies match MundusMaker', { skip: existsSync(MUNDUS) ? false : 'MundusMaker is not beside this repository' }, async () => {
  for (const [path, text] of Object.entries(await copies())) {
    assert.ok(existsSync(new URL(`../../${path}`, import.meta.url)) && file(path) === text, `${path} differs: run node scripts/mundus.js`);
  }
});

test('the lists hold names and numbers only', () => {
  const look = (v, where) => {
    if (typeof v === 'string') assert.ok(v.length <= 120, `${where} is ${v.length} characters long`);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { assert.doesNotMatch(k, /^(desc|description|effect|text|system|rules)$/i, `${where}.${k}`); look(x, `${where}.${k}`); }
  };
  // _meta describes the file and holds the publisher's notice
  look({ ...coc7, _meta: null }, 'coc7');
  look({ ...vtm5, _meta: null }, 'vtm5');
});

/** Everything in `made` is in `kept` too: importing may add to a sheet but loses nothing. */
function keeps(kept, made, where) {
  if (made && typeof made === 'object') {
    assert.ok(kept && typeof kept === 'object', `${where} is gone`);
    if (Array.isArray(made)) assert.equal(kept.length, made.length, where);
    for (const [k, v] of Object.entries(made)) keeps(kept[k], v, `${where}.${k}`);
  } else if (made !== '' && made != null) assert.equal(kept, made, where);
}

test('built investigators are legal, and everything reaches the sheet', () => {
  for (let i = 0; i < 120; i++) {
    const rng = makeRng(`investigator ${i}`);
    const d = { name: `Nr ${i}`, era: i % 3 ? '1920s' : 'Modern', age: 15 + (i * 7) % 75, method: ['quick', 'roll', 'points'][i % 3] };
    C.autoInvestigator(d, coc7, rng);
    assert.deepEqual(C.creationIssues(d, coc7), [], `investigator ${i}`);
    const made = JSON.parse(JSON.stringify(C.buildInvestigator(d, coc7)));
    const c = fromCreator('coc7', d.name, made);
    assert.deepEqual(c.warnings, [], `investigator ${i}`);
    assert.deepEqual([c.system, c.source, c.name], ['coc7', 'creator', d.name]);
    keeps(c.data, made, `investigator ${i}`);
  }
});

test('built vampires are legal, and everything reaches the sheet', () => {
  const ages = ['', ...vtm5.ages.map((a) => a.key)];
  for (let i = 0; i < 120; i++) {
    const d = { clan: vtm5.clans[i % vtm5.clans.length].name, age: ages[i % ages.length] };
    if (!V.agesFor(V.clanOf(d, vtm5), vtm5).some((a) => a.key === d.age)) delete d.age;
    autoKindred(d, vtm5, { rng: makeRng(`kindred ${i}`), year: 2026 });
    assert.deepEqual(V.creationIssues(d, vtm5), [], `vampire ${i}`);
    const made = JSON.parse(JSON.stringify(V.buildCharacter(d, vtm5)));
    const c = fromCreator('vtm5', d.name, made);
    assert.deepEqual(c.warnings, [], `vampire ${i}`);
    keeps(c.data, made, `vampire ${i}`);
  }
});
