// Call of Cthulhu without a browser or a database: the arithmetic in coc.js, NPC quick rolls, and
// importing and exporting investigators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as coc from '../../site/js/coc.js';
import { npcFromInvestigator, normalizeInvestigator, withBonus } from '../../site/js/cocimport.js';
import { detectFormat, exportCharacter, exportFileName, importCharacter, importCharacterFile, npcFromCharacter } from '../../site/js/importers.js';

coc.setCatalog(JSON.parse(readFileSync(new URL('../../site/data/coc7.json', import.meta.url), 'utf8')));

// a sheet in MundusMaker's format
const gladys = {
  era: '1920s', player: 'Ana', age: 31, sex: 'F', residence: 'Boston', birthplace: 'Salem',
  occupation: { name: 'Journalist', creditRange: [9, 30] },
  characteristics: { STR: 45, CON: 60, SIZ: 50, DEX: 65, APP: 70, INT: 75, POW: 55, EDU: 80 },
  luck: 45, luckStart: 50, hp: { max: 11, current: 9 }, mp: { max: 11, current: 11 }, san: { start: 55, current: 48, max: 97 },
  damageBonus: '0', build: 0, move: 8, dodge: 32, ownLanguage: 'English',
  skills: [
    { name: 'Library Use', value: 60, occupational: true }, { name: 'Psychology', value: 45, occupational: true, improve: true },
    { name: 'Art/Craft (Photography)', value: 40, occupational: true }, { name: 'Firearms (Handgun)', value: 35 },
    { name: 'Credit Rating', value: 20, occupational: true }, { name: 'Cthulhu Mythos', value: 2 },
  ],
  weapons: [{ name: '.32 automatic', skill: 35, skillName: 'Firearms (Handgun)', damage: '1D8', range: '15 yards', attacks: '1 (3)', ammo: '8', malf: '99' }],
  gear: [{ name: 'Box camera' }, { name: 'Notebook and pencils' }], fellows: ['Walter Dobbs'],
  cash: '$40', spendingLevel: '$10', assets: '$1,000',
  backstory: { description: 'Ink on her cuffs.', significantPeople: 'Her editor.' }, keyConnection: 'significantPeople',
  development: { log: [] }, notes: 'Owes the landlady.',
};
const file = (data, more = {}) => ({ format: 'mundusmaker.character', version: 1, app: 'MundusMaker 1.11.0', name: 'Gladys Pruitt', system: 'coc7', data, ...more });

test('Hard needs half the value and Extreme a fifth, rounded down', () => {
  assert.deepEqual([1, 2, 3].map((difficulty) => coc.needed(65, difficulty)), [65, 32, 13]);
  assert.deepEqual([1, 2, 3].map((difficulty) => coc.needed(4, difficulty)), [4, 2, 0]);
});

test('an untrained skill has its starting value', () => {
  assert.equal(coc.skillValue(gladys, 'Library Use'), 60, 'trained');
  assert.equal(coc.skillValue(gladys, 'library use'), 60, 'whatever the capitals');
  assert.equal(coc.skillValue(gladys, 'First Aid'), 30);
  assert.equal(coc.skillValue(gladys, 'Language (Own)'), 80, 'EDU');
  assert.equal(coc.startValue(gladys, 'Dodge'), 32, 'half of DEX');
  assert.equal(coc.skillValue({ ...gladys, dodge: 40 }, 'Dodge'), 40, 'written on the sheet by hand');
  assert.equal(coc.skillValue(gladys, 'Firearms (Rifle/Shotgun)'), 25, 'a specialism with a value of its own');
  assert.equal(coc.skillValue(gladys, 'Science (Astronomy)'), 1, 'any other of its group');
  assert.equal(coc.skillValue(gladys, 'Juggling'), null, 'the game does not know it');
});

test('the skill list holds trained skills and every common skill of the era', () => {
  const rows = coc.skillRows(gladys), by = (name) => rows.find((r) => r.name === name);
  assert.deepEqual([by('Psychology').value, by('Psychology').occupational, by('Psychology').improve, by('Psychology').trained], [45, true, true, true]);
  assert.deepEqual([by('Swim').value, by('Swim').trained], [20, false]);
  assert.equal(by('Computer Use'), undefined, 'not in the 1920s');
  assert.ok(coc.skillRows({ ...gladys, era: 'Modern' }).some((r) => r.name === 'Computer Use'));
  assert.equal(rows.filter((r) => r.name === 'Library Use').length, 1);
  assert.equal(coc.skillRows({ ...gladys, skills: [{ name: 'Credit Rating', value: 20, improve: true }] }).find((r) => r.name === 'Credit Rating').improve, false, 'Credit Rating is never ticked');
});

test('a weapon uses its linked skill, and everyone can fight unarmed', () => {
  const [pistol, fists] = coc.weapons(gladys);
  assert.equal(coc.weaponValue({ ...gladys, skills: [{ name: 'Firearms (Handgun)', value: 52 }] }, pistol), 52, 'the skill moved on, the number beside the weapon did not');
  assert.equal(coc.weaponValue(gladys, { name: 'Heirloom sabre', skill: 30 }), 30);
  assert.deepEqual([fists.name, coc.weaponValue(gladys, fists)], ['Unarmed', 25]);
  assert.equal(coc.weapons({ weapons: [{ name: 'Fists' }] }).length, 1);
  assert.deepEqual(coc.damages({ damage: '4D6/2D6/1D6' }), ['4D6', '2D6', '1D6']);
});

test('picked traits carry a name, a value and a database key', () => {
  assert.deepEqual(coc.traitInfo(gladys, 'char:STR'), { name: 'STR', value: 45, trait: 'char:STR' });
  assert.deepEqual(coc.traitInfo(gladys, 'luck'), { name: 'Luck', value: 45, trait: 'luck' });
  assert.deepEqual(coc.traitInfo(gladys, 'skill:psychology'), { name: 'Psychology', value: 45, trait: 'skill:psychology' });
  assert.deepEqual(coc.traitInfo(gladys, 'weapon:.32 automatic'), { name: '.32 automatic', value: 35, trait: 'skill:Firearms (Handgun)', label: '.32 automatic' });
  assert.equal(coc.traitInfo(gladys, 'weapon:Bazooka'), null);
  assert.equal(coc.traitInfo(gladys, 'skill:Juggling'), null);
});

test("an NPC's quick rolls are read from plain lines and written back the same way", () => {
  const { pools, unread } = coc.parseRolls('Fighting (Brawl) 45, 1D3+1D4\nDodge 25\nSpot Hidden: 60%\n.45 revolver 40 (damage 1D10+2)\nSTR - 90\n\nHates cats\nBite 50, lots');
  assert.deepEqual(pools, [
    { label: 'Fighting (Brawl)', value: 45, damage: '1D3+1D4' }, { label: 'Dodge', value: 25 }, { label: 'Spot Hidden', value: 60 },
    { label: '.45 revolver', value: 40, damage: '1D10+2' }, { label: 'STR', value: 90 },
  ]);
  assert.deepEqual(unread, ['Hates cats', 'Bite 50, lots']);
  assert.deepEqual(coc.parseRolls(pools.map(coc.rollLine).join('\n')), { pools, unread: [] });
});

test('only dice the database can roll count as a formula', () => {
  for (const good of ['1D8', '1d8+DB', '2D6 + 4', '1D3+half DB', '1D3+½DB', '1D10–1', '3']) assert.ok(coc.isFormula(good), good);
  for (const bad of ['', 'D', '1D8+', '1D8*2', 'a lot', '1000D6', '1D8;drop']) assert.ok(!coc.isFormula(bad), bad);
});

test('importing a MundusMaker investigator keeps everything on the sheet', () => {
  assert.equal(detectFormat(file(gladys)), 'mundusmaker');
  const c = importCharacter(file(gladys), 'coc7');
  assert.deepEqual([c.system, c.name, c.source, c.portrait], ['coc7', 'Gladys Pruitt', 'mundusmaker', null]);
  assert.deepEqual(c.warnings, []);
  for (const [key, value] of Object.entries(gladys)) {
    if (key !== 'skills' && key !== 'backstory') assert.deepEqual(c.data[key], value, key);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(c.data.backstory).filter(([, text]) => text)), gladys.backstory);
  assert.deepEqual(c.data.skills, gladys.skills.map((s) => ({ name: s.name, value: s.value, occupational: !!s.occupational, improve: !!s.improve })));
  assert.equal(coc.facts(c.data), 'Journalist, 1920s, age 31');
});

test('a damaged sheet is repaired instead of refused', () => {
  const { data, warnings } = normalizeInvestigator({
    characteristics: { str: '45', CON: 6000, luck: 3 }, occupation: 'Farmer', age: 'old', luck: 250, hp: { max: 12 }, san: null, dodge: null,
    skills: [{ name: 'Ride', value: '40' }, { name: 'ride', value: 90 }, { name: ' ', value: 3 }, null, 'Swim'],
    weapons: [{ name: 'Pitchfork', damage: '1D6+DB', skill: '30' }, { damage: '1D4' }], gear: ['Lantern', { name: 'Rope' }, null], fellows: 'nobody',
    majorWound: 'yes', dying: true, somethingElse: 1, backstory: { story: 'Long.', secret: 'x' }, development: { log: Array(80).fill({ n: 1 }) },
  });
  assert.equal(data.characteristics.STR, 45);
  assert.equal(data.characteristics.CON, 999);
  assert.equal(data.characteristics.SIZ, 50, 'what is missing keeps the starting value');
  assert.deepEqual([data.age, data.luck], [30, 99]);
  assert.deepEqual(data.occupation, { name: 'Farmer', creditRange: [0, 99] });
  assert.deepEqual(data.hp, { max: 12, current: 12 });
  assert.deepEqual(data.skills, [{ name: 'Ride', value: 40, occupational: false, improve: false }]);
  assert.deepEqual(data.weapons.map((w) => w.name), ['Pitchfork']);
  assert.deepEqual(data.gear, [{ name: 'Lantern' }, { name: 'Rope' }]);
  assert.deepEqual([data.fellows, data.majorWound, data.dying], [[], false, true]);
  assert.equal('somethingElse' in data || 'secret' in data.backstory, false);
  assert.equal(data.development.log.length, 30);
  assert.deepEqual(warnings, ['Skipped unknown characteristic "luck".', '"ride" was on the sheet twice; the first one counts.']);
  assert.doesNotThrow(() => normalizeInvestigator('nonsense'));
});

test('a file for the other game is refused, and an entry file gives the sheet for the right one', async () => {
  assert.throws(() => importCharacter(file(gladys), 'vtm5'), /Gladys Pruitt is a Call of Cthulhu character, and this chronicle plays Vampire: The Masquerade\./);
  assert.throws(() => importCharacter({ ...file({}), system: 'vtm5' }, 'coc7'), /is a Vampire: The Masquerade character, and this chronicle plays Call of Cthulhu\./);
  const entry = { id: 'x', name: 'Two lives', type: 'character', blocks: [{ kind: 'sheet', system: 'vtm5', data: {} }, { kind: 'sheet', system: 'coc7', data: gladys }] };
  assert.equal(importCharacter(entry, 'coc7').data.occupation.name, 'Journalist');
  assert.equal(importCharacter(entry, 'vtm5').system, 'vtm5');
  await assert.rejects(importCharacterFile(new TextEncoder().encode('%PDF-1.7 …'), 'coc7'), /can't be read from a PDF yet/);
  await assert.rejects(importCharacterFile(new TextEncoder().encode('{"a":1}'), 'coc7'), /Character file on a Call of Cthulhu sheet/);
});

test('an exported investigator imports unchanged', () => {
  const { data } = importCharacter(file(gladys));
  const out = JSON.parse(JSON.stringify(exportCharacter({ name: 'Gladys Pruitt', system: 'coc7', data })));
  assert.deepEqual([out.format, out.version, out.system, out.name], ['mundusmaker.character', 1, 'coc7', 'Gladys Pruitt']);
  assert.deepEqual(importCharacter(out, 'coc7').data, data);
  assert.equal(exportFileName('Gladys Pruitt'), 'Gladys-Pruitt.character.json');
});

test('NPC damage has the damage bonus written in', () => {
  assert.equal(withBonus('1D8+DB', '+1D4'), '1D8+1D4');
  assert.equal(withBonus('1D8+DB', '1D4'), '1D8+1D4');
  assert.equal(withBonus('1D8+DB', '-1'), '1D8-1');
  assert.equal(withBonus('1D8+DB', '−2'), '1D8-2', 'a typographic minus');
  assert.equal(withBonus('1D3+DB', '0'), '1D3');
  assert.equal(withBonus('1D8+half DB', '+1D4'), '1D8+1D2');
  assert.equal(withBonus('1D8+½DB', '-1'), '1D8');
  assert.equal(withBonus('4D6/2D6/1D6', '+1D4'), '4D6/2D6/1D6');
});

test('an NPC filled in from an investigator has working quick rolls', () => {
  const npc = npcFromCharacter('Gladys', { ...normalizeInvestigator(gladys).data, damageBonus: '+1D4' }, 'coc7');
  assert.deepEqual([npc.name, npc.clan, npc.description], ['Gladys', 'Journalist', 'Ink on her cuffs.']);
  assert.deepEqual(npc.pools.slice(0, 4), [
    { label: '.32 automatic', value: 35, damage: '1D8' }, { label: 'Unarmed', value: 25, damage: '1D3+1D4' }, { label: 'Dodge', value: 32 }, { label: 'Library Use', value: 60 },
  ]);
  assert.ok(!npc.pools.some((p) => /Credit Rating|Cthulhu Mythos|Firearms/.test(p.label)));
  assert.match(npc.notes, /^STR 45, CON 60/);
  assert.match(npc.notes, /Hit points 9 of 11, Magic points 11, Sanity 48, Luck 45/);
  assert.match(npc.notes, /Significant people: Her editor\./);
  assert.deepEqual(coc.parseRolls(npc.pools.map(coc.rollLine).join('\n')).unread, [], 'the editor can read every line it is given');
  assert.deepEqual(npcFromInvestigator('Nobody', coc.blankSheet()).pools.map((p) => p.label), ['Unarmed', 'Dodge']);
});
