// Call of Cthulhu in the database: sheet validation, percentile rolls, Luck, Sanity and the
// development phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adminClient, chronicleWith, investigator, newUser, refused, rows, rpc, sheet } from './helpers.js';

async function seated(overrides = {}) {
  const ctx = await chronicleWith(['Ana', 'Ben'], 'coc7');
  const [ana, ben] = ctx.players;
  const id = await rpc(ana, 'create_character', { p_chronicle: ctx.chronicle, p_name: 'Olive Sykes', p_data: investigator(overrides) });
  await rpc(ana, 'choose_character', { p_table: ctx.table, p_character: id });
  const roll = (trait, more = {}) => rpc(ana, 'roll_check', { p_table: ctx.table, p_character: id, p_trait: trait, ...more });
  const data = async () => (await rows(ana, 'characters', (q) => q.eq('id', id)))[0].data;
  const patch = (path, value) => rpc(ana, 'patch_character', { p_id: id, p_path: path, p_value: value });
  return { ...ctx, ana, ben, id, roll, data, patch };
}
const skillOf = (d, name) => d.skills.find((s) => s.name === name);
/** Rolls until the result is the one a test needs. They are all common results. */
async function until(make, ok, tries = 60) {
  for (let i = 0; i < tries; i++) { const r = await make(); if (ok(r)) return r; }
  throw new Error('the dice never came up');
}
const admin = async (fn, args) => { const { data, error } = await adminClient().rpc(fn, args); if (error) throw new Error(error.message); return data; };

test('a chronicle plays one game, and characters and rolls have to match it', async () => {
  const { st, ana, chronicle, table, code, id } = await seated();
  const [c] = await rows(ana, 'chronicles', (q) => q.eq('id', chronicle));
  assert.equal(c.system, 'coc7');
  assert.equal((await rows(ana, 'characters', (q) => q.eq('id', id)))[0].system, 'coc7');
  assert.equal((await rpc(ana, 'table_roster', { p_table: table })).find((r) => r.character_id === id).clan, 'Librarian');
  assert.equal((await rpc(await newUser('Late'), 'invite_info', { p_code: code }))[0].system, 'coc7');

  await refused(st.client.from('chronicles').update({ system: 'vtm5' }).eq('id', chronicle), /permission denied|42501/);
  await refused(rpc(st, 'create_chronicle', { p_name: 'Elsewhere', p_system: 'dnd2024' }), /choose Vampire or Call of Cthulhu/);
  await refused(rpc(ana, 'roll_pool', { p_table: table, p_pool: 3 }), /this table plays Call of Cthulhu/);
  await refused(rpc(ana, 'rouse_check', { p_table: table, p_character: id }), /this table plays Call of Cthulhu/);
  const vampire = await chronicleWith(['Vic']);
  await refused(rpc(vampire.players[0], 'roll_check', { p_table: vampire.table, p_value: 50 }), /this table plays Vampire/);
  await refused(rpc(vampire.players[0], 'roll_dice', { p_table: vampire.table, p_formula: '1D6' }), /this table plays Vampire/);

  const npc = (await st.client.from('npcs').insert({ chronicle_id: chronicle, name: 'Father Dunne' }).select()).data[0];
  assert.equal((await rpc(st, 'roll_check', { p_table: table, p_npc: npc.id, p_value: 45 })).who, 'The Keeper');
  assert.equal((await rpc(st, 'roll_check', { p_table: table, p_npc: npc.id, p_value: 45, p_as: 'A voice' })).who, 'A voice');
  await refused(rpc(ana, 'roll_check', { p_table: table, p_npc: npc.id, p_value: 45 }), /only storytellers roll for NPCs/);
});

test('an investigator\'s sheet is validated field by field', async () => {
  const { ana, id, chronicle, patch, data } = await seated({ hunger: 3, clan: 'Brujah', junk: 1, luck: 400, san: { start: 60, current: 120, max: 99 }, majorWound: 'yes', dying: true });
  const d = await data();
  assert.deepEqual([d.hunger, d.clan, d.junk, d.majorWound], [undefined, undefined, undefined, undefined]);
  assert.deepEqual([d.luck, d.san.current, d.dying, d.occupation.name, d.backstory.traits], [99, 99, true, 'Librarian', 'Never late']);
  assert.equal(d.weapons[0].skill, 40, 'a weapon follows the skill it names');

  assert.equal((await patch(['characteristics', 'STR'], 65)).characteristics.STR, 65);
  assert.equal((await patch(['hp', 'current'], 7)).hp.current, 7);
  assert.equal((await patch(['backstory', 'phobias'], 'Deep water')).backstory.phobias, 'Deep water');
  assert.equal((await patch(['tempInsane'], true)).tempInsane, true);
  const trained = await patch(['skills'], [{ name: 'firearms (handgun)', value: 55 }, { name: 'Dodge', value: 48 }]);
  assert.deepEqual([trained.weapons[0].skill, trained.dodge], [55, 48], 'weapons and Dodge keep up with the skills');
  assert.equal((await patch(['weapons'], [{ name: 'Knife', skill: 30, damage: '1D4+DB' }])).weapons[0].skill, 30, 'a weapon without a skill keeps its number');

  await refused(patch(['hunger'], 2), /unknown sheet field/);
  await refused(patch(['characteristics', 'LUK'], 50), /unknown sheet field/);
  await refused(patch(['majorWound'], 'yes'), /true or false/);
  await refused(patch(['skills'], { a: 1 }), /must be a list/);
  await refused(patch(['notes'], ['x']), /must be text/);
  const replaced = await rpc(ana, 'replace_character_data', { p_id: id, p_data: { age: 50, disciplines: [] }, p_source: 'mundusmaker' });
  assert.deepEqual(replaced, { age: 50 });
  const made = await rpc(ana, 'create_character', { p_chronicle: chronicle, p_name: 'Second', p_data: investigator(), p_source: 'creator' });
  assert.equal((await rows(ana, 'characters', (q) => q.eq('id', made)))[0].source, 'creator');
  const vampire = await chronicleWith(['Vic']);
  const kindred = await rpc(vampire.players[0], 'create_character', { p_chronicle: vampire.chronicle, p_name: 'Vic', p_data: sheet() });
  await refused(rpc(vampire.players[0], 'patch_character', { p_id: kindred, p_path: ['luck'], p_value: 5 }), /unknown sheet field/);
});

test('untrained skills have the base values from coc7.json', async () => {
  const { ana } = await seated();
  const coc = JSON.parse(readFileSync(new URL('../../site/data/coc7.json', import.meta.url), 'utf8'));
  const d = { characteristics: { DEX: 55, EDU: 80 } };
  const expected = { 'DEX/2': 27, EDU: 80 };
  const names = coc.skills.map((s) => [s.name, expected[s.base] ?? s.base]);
  for (const [group, { base, list }] of Object.entries(coc.specialisms)) {
    names.push([`${group} (Something new)`, base]);
    for (const s of list) names.push(Array.isArray(s) ? [`${group} (${s[0]})`, s[1]] : [`${group} (${s})`, base]);
  }
  const bases = await Promise.all(names.map(([p_name]) => rpc(ana, 'coc_skill_base', { p_name, d })));
  assert.deepEqual(names.map(([n], i) => [n, bases[i]]), names);
  assert.equal(await rpc(ana, 'coc_skill_base', { p_name: 'Juggling', d }), null);
});

test('success levels, criticals and fumbles', async () => {
  const { ana } = await seated();
  const cases = [ // result, value, difficulty, luck spent -> level, outcome
    [45, 45, 1, false, 1, 'regular'], [46, 45, 1, false, 0, 'failure'], [22, 45, 1, false, 2, 'hard'], [23, 45, 1, false, 1, 'regular'],
    [9, 45, 1, false, 3, 'extreme'], [10, 45, 1, false, 2, 'hard'], [1, 45, 1, false, 4, 'critical'], [1, 3, 3, false, 4, 'critical'],
    [30, 45, 2, false, 1, 'failure'], [22, 45, 2, false, 2, 'hard'], [22, 45, 3, false, 2, 'failure'], [9, 45, 3, false, 3, 'extreme'],
    [96, 49, 1, false, 0, 'fumble'], [95, 49, 1, false, 0, 'failure'], [96, 50, 1, false, 0, 'failure'], [99, 50, 1, false, 0, 'failure'],
    [100, 99, 1, false, 0, 'fumble'], [96, 60, 2, false, 0, 'fumble'], [97, 99, 1, false, 1, 'regular'], [97, 99, 2, false, 0, 'fumble'],
    [1, 1, 1, true, 1, 'regular'], [100, 200, 1, false, 0, 'fumble'], [40, 200, 1, false, 3, 'extreme'],
  ];
  const got = await Promise.all(cases.map(([p_result, p_value, p_difficulty, p_luck]) => rpc(ana, 'coc_eval', { p_result, p_value, p_difficulty, p_luck })));
  assert.deepEqual(got.map((v, i) => [...cases[i].slice(0, 4), v.level, v.outcome]), cases);
});

test('a check reads the sheet, and its dice add up', async () => {
  const { ana, ben, table, id, roll } = await seated();
  const r = await roll('skill:library use', { p_difficulty: 2 });
  assert.deepEqual([r.kind, r.label, r.who, r.pool, r.difficulty], ['check', 'Library Use', 'Olive Sykes', 70, 2]);
  assert.deepEqual(r.parts, [{ name: 'Library Use', value: 70 }]);
  assert.equal((await roll('char:str')).pool, 50);
  assert.equal((await roll('luck')).pool, 45);
  assert.equal((await roll('skill:Swim')).pool, 20, 'untrained: the base value');
  assert.equal((await roll('skill:Dodge')).pool, 27);
  assert.equal((await roll('skill:Language (Own)')).pool, 80);
  assert.equal((await roll('skill:Firearms (Handgun)', { p_label: '.38 revolver' })).label, '.38 revolver');
  for (const bonus of [0, 1, 2, -1, -2, 9]) {
    const { detail: d } = await roll('char:INT', { p_bonus: bonus });
    const kept = Math.max(-2, Math.min(2, bonus));
    assert.equal(d.bonus, kept);
    assert.equal(d.tens.length, 1 + Math.abs(kept));
    const each = d.tens.map((t) => (t * 10 + d.units) || 100);
    assert.equal(d.result, kept >= 0 ? Math.min(...each) : Math.max(...each));
  }
  const free = await rpc(ana, 'roll_check', { p_table: table, p_value: 35 });
  assert.deepEqual([free.pool, free.who, free.label], [35, 'Ana', 'Percentile roll']);
  await refused(roll('skill:Juggling'), /no skill called Juggling/);
  await refused(roll('char:LUK'), /unknown characteristic/);
  await refused(roll('attr:strength'), /unknown trait/);
  await refused(roll('luck', { p_difficulty: 4 }), /Regular, Hard or Extreme/);
  await refused(rpc(ben, 'roll_check', { p_table: table, p_character: id, p_trait: 'luck' }), /not your character/);
  await refused(rpc(ana, 'roll_check', { p_table: table }), /roll against a number/);
});

test('a success ticks the skill, except with a bonus die, Luck or a hidden roll', async () => {
  const sure = { characteristics: { ...investigator().characteristics, EDU: 900 }, skills: ['Occult', 'Law', 'Ride', 'Climb', 'Track', 'Credit Rating', 'Cthulhu Mythos'].map((name) => ({ name, value: 900 })) };
  const { ana, st, table, id, roll, data, patch } = await seated(sure);
  const won = (trait, more) => until(() => roll(trait, more), (r) => r.outcome !== 'fumble');
  const ticked = async (name) => !!skillOf(await data(), name)?.improve;

  assert.equal((await won('skill:Occult')).detail.ticked, true);
  assert.equal(await ticked('Occult'), true);
  assert.equal((await won('skill:Occult')).detail.ticked, false, 'it only takes one tick');
  assert.equal(await ticked('Occult'), true);
  await won('skill:Language (Own)');
  assert.deepEqual(skillOf(await data(), 'Language (Own)'), { name: 'Language (Own)', value: 900, occupational: false, improve: true }, 'an untrained skill gets a line');
  await won('skill:Law', { p_bonus: 1 });
  assert.equal(await ticked('Law'), false, 'not with a bonus die');
  await won('skill:Track', { p_bonus: -1 });
  assert.equal(await ticked('Track'), true, 'a penalty die is no help');
  await won('skill:Credit Rating');
  await won('skill:Cthulhu Mythos');
  assert.deepEqual([await ticked('Credit Rating'), await ticked('Cthulhu Mythos')], [false, false]);
  await until(() => rpc(st, 'roll_check', { p_table: table, p_character: id, p_trait: 'skill:Ride', p_private: true }), (r) => r.outcome !== 'fumble');
  assert.equal(await ticked('Ride'), false, 'the Keeper\'s hidden roll leaves no mark on the player\'s sheet');
  await won('skill:Ride', { p_private: true });
  assert.equal(await ticked('Ride'), true);

  // the Keeper sets the difficulty afterwards, and the tick changes with the result
  const plain = await until(() => rpc(ana, 'roll_check', { p_table: table, p_character: id, p_trait: 'skill:Climb' }), (r) => r.successes < 4 && r.outcome !== 'fumble');
  assert.equal(plain.detail.ticked, true);
  await patch(['skills'], (await data()).skills.map((s) => (s.name === 'Climb' ? { ...s, value: 40 } : s)));
  const again = await until(async () => { await patch(['skills'], (await data()).skills.map((s) => ({ ...s, improve: false }))); return roll('skill:Climb'); }, (r) => r.outcome === 'regular');
  assert.equal(await ticked('Climb'), true);
  const hard = await rpc(st, 'set_roll_difficulty', { p_roll: again.id, p_difficulty: 2 });
  assert.deepEqual([hard.outcome, hard.successes, hard.detail.ticked, hard.detail.result], ['failure', 1, false, again.detail.result]);
  assert.equal(await ticked('Climb'), false);
  assert.equal((await rpc(st, 'set_roll_difficulty', { p_roll: again.id, p_difficulty: null })).outcome, 'regular');
  assert.equal(await ticked('Climb'), true);
  await refused(rpc(ana, 'set_roll_difficulty', { p_roll: again.id, p_difficulty: 1 }), /only storytellers/);
  await refused(rpc(st, 'set_roll_difficulty', { p_roll: again.id, p_difficulty: 5 }), /Regular, Hard or Extreme/);
});

test('a failed roll can be pushed once, by the player who rolled it', async () => {
  const { ana, ben, roll, table, id } = await seated({ skills: [{ name: 'Occult', value: 900 }, { name: 'Law', value: 1 }, { name: 'Fighting (Brawl)', value: 1 }], characteristics: { ...investigator().characteristics, APP: 1 }, luck: 1 });
  const push = (r, who = ana) => rpc(who, 'push_check', { p_roll: r.id });
  const lost = (trait, more) => until(() => roll(trait, more), (r) => r.outcome === 'failure');
  const first = await lost('skill:Law', { p_bonus: -1, p_label: 'Read the deed' });
  await refused(push(first, ben), /only the player who rolled/);
  const second = await push(first);
  assert.deepEqual([second.kind, second.parent_id, second.label, second.pool, second.detail.bonus, second.detail.tens.length], ['push', first.id, 'Read the deed', 1, -1, 2]);
  assert.equal((await rows(ana, 'rolls', (q) => q.eq('id', first.id)))[0].rerolled, true);
  await refused(push(first), /already pushed/);
  await refused(push(second), /a pushed roll stands/);
  await refused(rpc(ana, 'spend_luck', { p_roll: second.id }), /a pushed roll stands/);
  assert.equal((await push(await lost('char:APP'))).kind, 'push', 'characteristics too');
  await refused(push(await until(() => roll('skill:Occult'), (r) => r.successes > 0)), /only a failed roll/);
  await refused(push(await until(() => roll('skill:Law'), (r) => r.outcome === 'fumble', 200)), /a fumble stands/);
  await refused(push(await lost('skill:Fighting (Brawl)')), /in a fight/);
  await refused(push(await lost('luck')), /only skill and characteristic rolls/);
  const free = await until(() => rpc(ana, 'roll_check', { p_table: table, p_value: 1 }), (r) => r.outcome === 'failure');
  await refused(rpc(ana, 'spend_luck', { p_roll: free.id }), /only investigators have Luck/);
  const dice = await rpc(ana, 'roll_dice', { p_table: table, p_formula: '1D6', p_character: id });
  await refused(push(dice), /only skill and characteristic rolls/);
});

test('a Keeper who became a player can no longer change an investigator through an old roll', async () => {
  const { st, ben, chronicle, code, table, id, data } = await seated({ luck: 99, skills: [{ name: 'Law', value: 5 }] });
  const old = await until(() => rpc(st, 'roll_check', { p_table: table, p_character: id, p_trait: 'skill:Law' }), (r) => r.outcome === 'failure');
  const role = (by, who, p_role) => rpc(by, 'set_member_role', { p_chronicle: chronicle, p_user: who.id, p_role });
  await role(st, ben, 'storyteller');
  await role(ben, st, 'player');
  await rpc(st, 'join_table', { p_code: code });
  await refused(rpc(st, 'spend_luck', { p_roll: old.id }), /not your character/);
  await refused(rpc(st, 'push_check', { p_roll: old.id }), /not your character/);
  assert.equal((await data()).luck, 99);
});

test('spending Luck buys a success point for point and removes the tick', async () => {
  const { ana, ben, roll, data, patch } = await seated({ luck: 99, skills: [{ name: 'Occult', value: 40 }] });
  const spend = (r, p_level, who = ana) => rpc(who, 'spend_luck', { p_roll: r.id, p_level });
  // cleared each time, because a success on the way would leave a tick
  const occult = (outcome) => until(async () => { await patch(['skills'], [{ name: 'Occult', value: 40 }]); return roll('skill:Occult'); }, (r) => r.outcome === outcome);
  const missed = await occult('failure');
  const cost = missed.detail.result - 40;
  await refused(spend(missed, 1, ben), /only the player who rolled/);
  const bought = await spend(missed, 1);
  assert.deepEqual([bought.id, bought.outcome, bought.detail.result, bought.detail.luck, bought.effect], [missed.id, 'regular', 40, cost, `Luck 99 → ${99 - cost}`]);
  assert.equal((await data()).luck, 99 - cost);
  assert.equal(!!skillOf(await data(), 'Occult').improve, false, 'Luck teaches nothing');
  await refused(spend(bought, 1), /that good already/);
  await refused(rpc(ana, 'push_check', { p_roll: bought.id }), /only a failed roll/);

  await patch(['luck'], 99);
  const regular = await occult('regular');
  assert.equal(!!skillOf(await data(), 'Occult').improve, true);
  const extreme = await spend(regular, 3);
  assert.deepEqual([extreme.outcome, extreme.detail.result, extreme.detail.ticked], ['extreme', 8, false]);
  assert.equal(!!skillOf(await data(), 'Occult').improve, false, 'and the tick it had is taken back');

  await patch(['luck'], 0);
  await refused(spend(await until(() => roll('skill:Occult'), (r) => r.outcome === 'failure'), 1), /there is only 0/);
  await refused(spend(await until(() => roll('skill:Occult'), (r) => r.outcome === 'fumble', 300), 1), /a fumble stands/);
});

test('a Sanity roll lowers Sanity and reports what follows', async () => {
  const { ana, st, table, id, data, patch } = await seated();
  const check = (p_loss, more = {}) => rpc(ana, 'sanity_check', { p_table: table, p_character: id, p_loss, ...more });
  const set = (n) => patch(['san', 'current'], n);
  await set(99);
  const calm = await until(() => check('0/1D6'), (r) => r.outcome === 'success');
  assert.deepEqual([calm.kind, calm.label, calm.pool, calm.effect, calm.flags], ['sanity', 'Sanity', 99, 'Sanity stays at 99', []]);
  await set(50);
  const shaken = await check(' 5 / 5 ', { p_label: 'The thing in the well' });
  assert.deepEqual([shaken.label, shaken.effect, shaken.flags], ['The thing in the well', 'Sanity 50 → 45', ['int_roll']]);
  assert.deepEqual((await data()).san, { start: 60, current: 45, max: 99 });
  await set(20);
  assert.deepEqual((await check('5/5')).flags, ['int_roll', 'san_fifth']);
  await set(3);
  const last = await check('10/1D10+10');
  assert.deepEqual([last.effect, last.flags, last.detail.after], ['Sanity 3 → 0', ['san_zero'], 0]);
  await set(20);
  const fumble = await until(async () => { await set(20); return check('0/2D6+1'); }, (r) => r.outcome === 'fumble', 300);
  assert.equal(fumble.detail.loss.total, 13, 'a fumble loses the most it can');
  await set(20);
  const failed = await until(async () => { await set(20); return check('1D4'); }, (r) => r.outcome === 'failure');
  assert.equal(failed.detail.after, 20 - failed.detail.loss.total, 'a single loss is for a failure');
  for (const bad of ['', '1/2/3', 'lots', '1/DB']) await refused(check(bad), /write|damage bonus/);
  await refused(rpc(st, 'sanity_check', { p_table: table, p_character: null, p_loss: '0/1' }), /choose an investigator/);
  await refused(rpc(st, 'set_roll_difficulty', { p_roll: failed.id, p_difficulty: 2 }), /no difficulty/);
});

test('damage uses the damage bonus, and an Extreme success does maximum damage', async () => {
  const max = async (f, db, mode = 'max') => (await admin('roll_formula', { p_formula: f, p_db: db, p_mode: mode })).total;
  assert.deepEqual(await Promise.all([
    max('1D8+DB', '+1d4'), max('1d3 + 1 + db', '0'), max('1D6+half DB', '+1D6'), max('1D3+DB', '-2'), max('1D3+half DB', '−1'), max('2D6+4', null),
    max('1D4+2+DB', 'none'), max('1D6-1', null), max('7', null), max('1D3-9', null), max('D6', null), max('1D6+½ DB', '+1D4'),
  ]), [12, 4, 9, 1, 3, 16, 6, 5, 7, 0, 6, 8]);
  // impaling: maximum damage, plus the weapon dice again without the bonus
  const knife = await admin('roll_formula', { p_formula: '1D4+2+DB', p_db: '+1D4', p_mode: 'impale' });
  assert.deepEqual(knife.terms.map((t) => [t.text, !!t.again]), [['1D4', false], ['2', false], ['DB 1D4', false], ['1D4', true], ['2', true]]);
  assert.ok(knife.total >= 10 + 3 && knife.total <= 10 + 6);

  const { ana, st, table, id } = await seated();
  const shot = await rpc(ana, 'roll_dice', { p_table: table, p_formula: '1D10+DB', p_character: id, p_label: '.38 revolver' });
  assert.deepEqual([shot.kind, shot.label, shot.pool, shot.outcome, shot.successes], ['dice', '.38 revolver', 2, 'total', shot.detail.total]);
  assert.equal(shot.detail.terms.reduce((a, t) => a + t.dice.reduce((x, y) => x + y, 0), 0), shot.detail.total);
  assert.equal((await rpc(st, 'roll_dice', { p_table: table, p_formula: '3D6' })).pool, 3);
  for (const bad of ['', '1D', '1D8/1D6', 'DD', '1D6+', '123D6', '1D6 fire', "1D6'; drop table rolls"]) await refused(rpc(ana, 'roll_dice', { p_table: table, p_formula: bad }), /write dice like/);
  await refused(rpc(ana, 'roll_dice', { p_table: table, p_formula: '1D1' }), /no such thing/);
  await refused(rpc(st, 'roll_dice', { p_table: table, p_formula: '1D6+DB' }), /no sheet here/);
});

test('the development phase improves ticked skills and writes MundusMaker\'s log', async () => {
  const ticked = (name, value) => ({ name, value, occupational: true, improve: true });
  const { ana, ben, table, id, data, patch } = await seated({ luck: 0, skills: [ticked('Occult', 0), ticked('Law', 99), ticked('Cthulhu Mythos', 5), { name: 'Ride', value: 30 }, ticked('Firearms (Handgun)', 0)] });
  const develop = (more = {}, who = ana) => rpc(who, 'development_phase', { p_table: table, p_character: id, ...more });
  await refused(develop({}, ben), /not your character/);
  const r = await develop({ p_luck: true });
  assert.deepEqual([r.kind, r.label, r.pool, r.outcome], ['improve', 'Development phase', 4, 'improved']);
  const [occult, law, mythos, gun] = r.detail.results;
  assert.ok(occult.improved && occult.gain >= 1 && occult.gain <= 10 && occult.after === occult.gain);
  assert.deepEqual([law.name, law.gain, law.after], ['Law', 0, 99], 'nothing goes past 99');
  assert.deepEqual(mythos, { name: 'Cthulhu Mythos', before: 5, skipped: true, reason: 'Cthulhu Mythos does not use improvement checks.' });
  assert.ok(r.detail.luck.gain >= 1 && r.detail.luck.after === r.detail.luck.gain);
  const d = await data();
  assert.deepEqual(d.skills.map((s) => [s.name, s.value, !!s.improve]), [['Occult', occult.after, false], ['Law', 99, false], ['Cthulhu Mythos', 5, false], ['Ride', 30, false], ['Firearms (Handgun)', gun.after, false]]);
  assert.equal(d.weapons[0].skill, gun.after);
  assert.equal(d.luck, r.detail.luck.after);
  assert.equal(d.development.log.length, 1);
  assert.deepEqual(d.development.log[0].results, r.detail.results);
  assert.match(d.development.log[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  await refused(develop(), /no skill is ticked/);

  // reaching 90 in a skill gives Sanity back
  const mastered = await until(async () => { await patch(['skills'], [ticked('Occult', 89)]); await patch(['san', 'current'], 40); return develop(); }, (x) => x.detail.results[0].gain > 0, 150);
  assert.deepEqual(mastered.detail.sanity.skills, ['Occult']);
  assert.ok(mastered.detail.sanity.gain >= 2 && mastered.detail.sanity.gain <= 12);
  assert.equal((await data()).san.current, 40 + mastered.detail.sanity.gain);
  assert.ok((await data()).development.log.length <= 30);
});

test('the dice helpers can\'t be called directly, and percentile dice are fair', async () => {
  const { ana, id, table, chronicle } = await seated();
  for (const [fn, args] of Object.entries({
    coc_tick: { p_character: id, p_skill: 'Occult', p_value: 90, p_on: true }, coc_d100: { p_bonus: 0 }, roll_formula: { p_formula: '1D6', p_db: null, p_mode: 'max' }, roll_term: { p_term: '1D6', p_db: null, p_max: true },
    coc_own_check: { p_roll: id }, table_context: { p_table: table, p_character: id, p_npc: null, p_system: 'coc7' }, roll_context: { p_table: table, p_character: id, p_npc: null },
    new_roll: { p_table: table, p_chronicle: chronicle, p_character: id, p_npc: null, p_as: 'Ada', p_kind: 'check', p_label: 'x', p_private: false },
  })) await refused(rpc(ana, fn, args), /permission denied|42501/);
  await refused(ana.client.from('rolls').insert({ table_id: table, chronicle_id: chronicle, who: 'Ada', kind: 'check', label: 'x', pool: 1, successes: 4, outcome: 'critical' }), /permission denied|42501/);

  const digits = Array(10).fill(0);
  for (let batch = 0; batch < 6; batch++) {
    for (const d of await Promise.all(Array.from({ length: 25 }, () => admin('coc_d100', { p_bonus: 2 })))) for (const n of [...d.tens, d.units]) digits[n]++;
  }
  assert.equal(digits.reduce((a, b) => a + b), 600);
  for (const [i, n] of digits.entries()) assert.ok(n > 25 && n < 105, `digit ${i} came up ${n} times`); // 60 expected
});
