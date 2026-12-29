// Call of Cthulhu in the browser: rolls read the sheet and write back to it, and what only the
// Keeper may see is never shown to players.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, patch, play, saved, until } from './helpers.js';
import { chronicleWith, investigator, rows, rpc } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

/** A Keeper with a table, Ana's investigator at it, and Ana's page. */
async function evening(t, data = {}) {
  const world = await chronicleWith(['Ana'], 'coc7');
  const [ana] = world.players;
  const gladys = await play(ana, world, 'Gladys', data);
  const p = await b.open(t, ana, `#/t/${world.table}`);
  /** Rolls for Ana until the result is the one wanted. Each try has its own label. */
  const fall = async (wanted, trait, label) => {
    for (let i = 1; i <= 300; i++) {
      const r = await rpc(ana, 'roll_check', { p_table: world.table, p_character: gladys, p_trait: trait, p_label: `${label} (${i})` });
      if (wanted(r)) return r;
    }
    throw new Error('the dice never fell like that');
  };
  const latest = async () => (await rows(ana, 'rolls', (q) => q.eq('table_id', world.table).order('created_at', { ascending: false }).limit(1)))[0];
  return { ...world, ana, gladys, p, fall, latest };
}
const card = (label) => `all('.feed .roll').find((n) => n.innerText.includes(${JSON.stringify(label)}))`;
const feed = (text) => `document.querySelector('.feed').innerText.includes(${JSON.stringify(text)})`;
const mode = (name) => `all('.tray-modes button').find((n) => n.textContent === ${JSON.stringify(name)})`;
const inSheet = (name) => `all('.sheet button').find((n) => n.textContent.trim() === ${JSON.stringify(name)})`;

test('a skill picked on the sheet is rolled with the chosen bonus and difficulty', async (t) => {
  const { p, latest, gladys } = await evening(t);
  await p.click(inSheet('Library Use'));
  await p.sees(`document.querySelector('.tray').innerText.includes('Library Use 70')`);
  assert.match(await p.ev(`document.querySelector('.tray').innerText`), /35\/14/, 'what Hard and Extreme need');
  await p.click(`button('Roll Library Use')`);
  await p.sees(card('Library Use'));
  const plain = await latest();
  assert.deepEqual([plain.kind, plain.pool, plain.character_id, plain.detail.trait, plain.detail.skill, plain.detail.bonus], ['check', 70, gladys, 'skill', 'Library Use', 0]);
  await p.sees(`document.querySelector('.feed .roll').innerText.includes('${Number(plain.detail.result)}')`);

  // a weapon uses its skill, not the number written beside it
  await p.click(inSheet('.38 revolver'));
  await p.click(`document.querySelector('.tray [aria-label="One die more"]')`);
  await p.ev(`(() => { const s = document.querySelector('.tray select[aria-label="Difficulty"]'); s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await p.click(`button('Roll .38 revolver')`);
  await p.sees(card('.38 revolver'));
  const shot = await latest();
  assert.deepEqual([shot.pool, shot.difficulty, shot.detail.bonus, shot.detail.tens.length], [40, 2, 1, 2]);
  assert.ok(await p.ev(`${card('.38 revolver')}.innerText.includes('1 bonus die')`));
});

test('a failed roll can be pushed once, and only by the player who rolled it', async (t) => {
  const { p, st, table, fall, latest } = await evening(t);
  const missed = await fall((r) => r.outcome === 'failure', 'skill:Library Use', 'The locked archive');
  await p.sees(card(missed.label));
  const keeper = await b.open(t, st, `#/t/${table}`);
  await keeper.sees(card(missed.label));
  assert.equal(await keeper.ev(`${card(missed.label)}.innerText.includes('Push the roll')`), false);

  await p.click(`button('🗘 Push the roll')`);
  await p.click(`button('Push it')`);
  await p.sees(card(`${missed.label} (pushed)`));
  const again = await latest();
  assert.deepEqual([again.kind, again.pool], ['push', missed.pool]);
  await p.sees(`!all('button').some((n) => n.innerText.includes('Push the roll'))`);
  await keeper.sees(card(`${missed.label} (pushed)`));
});

test('spending Luck buys the offered success and lowers Luck on the sheet', async (t) => {
  const { p, ana, gladys, fall } = await evening(t, { luck: 99, skills: [{ name: 'Listen', value: 50 }] });
  const missed = await fall((r) => r.outcome === 'failure', 'skill:Listen', 'Footsteps above');
  const cost = missed.detail.result - 50;
  await p.sees(card(missed.label));
  await p.click(`button('🍀 Spend ${cost} Luck: Regular success')`);
  await p.sees(`${card(missed.label)}.innerText.includes('${cost} Luck spent')`);
  await until(async () => (await saved(ana, gladys)).luck === 99 - cost, 'the Luck to be spent');
  await p.sees(`document.querySelector('.sheet input[aria-label="Luck"]').value === '${99 - cost}'`);
});

test('weapon damage includes the damage bonus, and an Extreme success does maximum damage', async (t) => {
  const { p, latest } = await evening(t);
  await p.click(`all('.sheet button').find((n) => n.textContent.includes('1D3+DB'))`); // unarmed
  await p.sees(`document.querySelector('.tray').innerText.includes('DB is +1d4')`);
  await p.click(`button('Roll 1D3+DB')`);
  await p.sees(card('Unarmed: damage'));
  const punch = await latest();
  assert.ok(punch.detail.total >= 2 && punch.detail.total <= 7);
  assert.equal(await p.ev(`${card('Unarmed: damage')}.querySelector('.verdict strong').textContent`), String(punch.detail.total));

  await p.click(`all('.sheet button').find((n) => n.textContent.includes('1D10'))`);
  await p.ev(`(() => { const s = document.querySelector('.tray select[aria-label="Damage"]'); s.value = 'impale'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await p.click(`button('Roll 1D10')`);
  await p.sees(card('.38 revolver: damage'));
  const hit = await latest();
  assert.ok(hit.detail.total >= 11 && hit.detail.total <= 20, 'the most it can do, and its dice again');
});

test('a Sanity roll lowers Sanity on the sheet, and an unreadable loss is refused', async (t) => {
  const { p, ana, gladys, table } = await evening(t);
  await p.click(inSheet('Sanity'));
  await p.sees(`button('Roll Sanity 60')`);
  const loss = `document.querySelector('.tray input[aria-label^="Sanity loss"]')`;
  await p.click(`button('Roll Sanity 60')`);
  await p.sees(`toasts.some((x) => x.includes('Write the Sanity loss'))`);
  await p.click(loss);
  await p.type('a lot');
  await p.click(`button('Roll Sanity 60')`);
  await p.sees(`toasts.length === 2`);
  assert.deepEqual(await rows(ana, 'rolls', (q) => q.eq('table_id', table)), []);
  await p.ev(`${loss}.select()`);
  await p.type('6/6');
  await p.click(`button('Roll Sanity 60')`);
  await p.sees(feed('lost 6'));
  await p.sees(feed('5 or more at once'));
  assert.equal((await saved(ana, gladys)).san.current, 54);
  await p.sees(`document.querySelector('.sheet input[aria-label="Sanity"]').value === '54'`);
});

test('the development phase improves marked skills and clears the marks', async (t) => {
  const { p, ana, gladys } = await evening(t, { skills: [{ name: 'Listen', value: 0, improve: true }, { name: 'Occult', value: 30 }] });
  await p.click(mode('Development'));
  await p.sees(`document.querySelector('.tray').innerText.includes('Marked: Listen.')`);
  await p.click(`button('Roll 1 check')`);
  await p.click(`button('Roll it')`);
  await p.sees(feed('1 improved')); // a roll always beats 0
  const { skills, development } = await saved(ana, gladys);
  assert.ok(skills[0].value >= 1 && skills[0].value <= 10 && !skills[0].improve, JSON.stringify(skills));
  assert.equal(skills[1].value, 30);
  assert.equal(development.log.length, 1);
});

test('NPC quick rolls hide the name from players until it is shown', async (t) => {
  const { p, st, chronicle, table } = await evening(t);
  const k = await b.open(t, st, `#/c/${chronicle}/npcs`);
  await k.click(`button('+ Add an NPC')`);
  await k.click(`field('Name')`);
  await k.type('The curator');
  await k.click(`field('Quick rolls')`);
  await k.type('Fighting (Brawl) 45, 1D3+1D4\nHates cats');
  await k.click(`button('Add NPC')`);
  await k.sees(`document.querySelector('dialog').innerText.includes('Hates cats')`); // reported, not dropped
  await k.ev(`(() => { const n = field('Quick rolls'); n.value = 'Fighting (Brawl) 45, 1D3+1D4\\nDodge 25'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await k.click(`button('Add NPC')`);
  await k.sees(`!document.querySelector('dialog[open]')`);
  const [secret] = await rows(st, 'npc_secrets', (q) => q.eq('chronicle_id', chronicle));
  assert.deepEqual(secret.pools, [{ label: 'Fighting (Brawl)', value: 45, damage: '1D3+1D4' }, { label: 'Dodge', value: 25 }]);

  await k.goto(`#/t/${table}`);
  await k.click(`button('People')`);
  await k.click(`button('Roll as')`);
  await k.click(`button('Fighting (Brawl) 45')`);
  await k.sees(`document.querySelector('.tray .btn-roll').textContent.includes('45')`);
  await k.click(`document.querySelector('.tray .btn-roll')`);
  await k.sees(card('Fighting (Brawl)'));
  await p.sees(card('Fighting (Brawl)'));
  const shown = await p.ev(`${card('Fighting (Brawl)')}.innerText`);
  assert.match(shown, /The Keeper/);
  assert.doesNotMatch(await p.ev('document.body.innerText'), /The curator/);
});

test("a Keeper's private roll never reaches a player", async (t) => {
  const { p, st, table, ana } = await evening(t);
  await rpc(st, 'roll_check', { p_table: table, p_value: 60, p_label: 'Does it notice them?', p_private: true });
  await rpc(st, 'roll_check', { p_table: table, p_value: 60, p_label: 'A door slams' });
  await p.sees(card('A door slams'));
  assert.equal(await p.ev(feed('Does it notice them?')), false);
  assert.equal((await rows(ana, 'rolls', (q) => q.eq('table_id', table))).length, 1);
});

test("the investigator's page saves edits and updates the values that depend on them", async (t) => {
  const world = await chronicleWith(['Ana'], 'coc7');
  const [ana] = world.players;
  const id = await play(ana, world, 'Gladys');
  const p = await b.open(t, ana, `#/ch/${id}`);
  const now = () => saved(ana, id);
  const box = (label) => `document.querySelector('.sheet input[aria-label=${JSON.stringify(label)}]')`;

  // an untrained skill is added to the sheet once its value changes
  await p.click(box('Spot Hidden'));
  await p.ev(`${box('Spot Hidden')}.select()`);
  await p.type('55');
  await p.key('Tab');
  await until(async () => (await now()).skills.find((s) => s.name === 'Spot Hidden')?.value === 55, 'Spot Hidden');
  await p.click(`document.querySelector('.sheet [aria-label="Spot Hidden: marked to improve"]')`);
  await until(async () => (await now()).skills.find((s) => s.name === 'Spot Hidden')?.improve === true, 'the mark');

  // the weapon follows its skill
  await p.click(box('Firearms (Handgun)'));
  await p.ev(`${box('Firearms (Handgun)')}.select()`);
  await p.type('62');
  await p.key('Tab');
  await until(async () => (await now()).weapons[0].skill === 62, "the weapon's chance");

  // someone else's edit arrives without touching what is being typed
  await p.click(`field('Residence')`);
  await p.type('Arkham');
  await patch(world.st, id, ['hp', 'current'], 7);
  await p.sees(`${box('Hit points')}.value === '7'`);
  await p.type(', Mass.');
  await p.key('Tab');
  await until(async () => (await now()).residence === 'Arkham, Mass.', 'the residence');

  await patch(world.st, id, ['characteristics', 'STR'], 90);
  await p.sees(`${box('Strength')}.value === '90'`);
  await p.click(`button('↻ Work them out again')`);
  await until(async () => { const d = await now(); return d.damageBonus === '+1d4' && d.build === 1; }, 'the damage bonus');

  await p.click(`document.querySelector('.sheet .skill-find')`);
  await p.type('fire');
  assert.deepEqual(await p.ev(`all('.sheet [data-skill]').map((n) => n.dataset.skill)`), ['firearms (handgun)', 'firearms (rifle/shotgun)']);
});

test('a new Call of Cthulhu chronicle uses the right words on every page', async (t) => {
  const { st, players: [ana] } = await chronicleWith(['Ana']); // both have a Vampire chronicle already
  const k = await b.open(t, st, '#/');
  await k.sees(`document.querySelector('.game-choice input:checked').value === 'vtm5'`); // what was played last
  await k.click(`all('.game-option').find((n) => n.innerText.includes('Call of Cthulhu'))`);
  await k.sees(`document.body.innerText.includes("You'll be its Keeper")`);
  await k.click(`field('Name')`);
  await k.type('The Dobbs Estate');
  await k.click(`button('Create')`);
  await k.sees(`location.hash.startsWith('#/c/') && document.querySelector('.view').innerText.includes('The Dobbs Estate')`);
  const [made] = await rows(st, 'chronicles', (q) => q.eq('name', 'The Dobbs Estate'));
  assert.equal(made.system, 'coc7');
  const [table] = await rows(st, 'game_tables', (q) => q.eq('chronicle_id', made.id));
  const [{ code }] = await rows(st, 'table_invites', (q) => q.eq('table_id', table.id));

  const p = await b.open(t, ana, `#/join/${code}`);
  await p.sees(`document.querySelector('.view').innerText.includes('a game of Call of Cthulhu')`);
  await p.click(`button('Take your seat')`);
  await p.sees(`document.querySelector('.pane-sheet')?.innerText.includes('Who are you playing?')`);
  const words = (await p.ev('document.body.innerText')).replace('Storyteller (Keeper)', ''); // the test Keeper's display name
  assert.doesNotMatch(words, /storyteller|coterie|kindred|vampire/i);
  await p.click(`button('+ Create a character')`);
  await p.sees(`${JSON.stringify(`#/c/${made.id}/create`)} === location.hash && document.querySelector('.wiz-body h2')?.innerText === 'Investigator'`);

  await p.goto('#/');
  assert.deepEqual(await p.ev(`all('.card-link').map((n) => n.innerText.includes('The Dobbs Estate') === n.innerText.includes('Call of Cthulhu') && n.innerText.includes('Test Chronicle') === n.innerText.includes('Vampire'))`), [true, true]);
});

test('an investigator is imported with its portrait and exported unchanged', async (t) => {
  const { players: [ana], chronicle } = await chronicleWith(['Ana'], 'coc7');
  const p = await b.open(t, ana, `#/c/${chronicle}/characters`);
  const file = (system, name, data, more = '{}') => `new File([JSON.stringify({ format: 'mundusmaker.character', version: 1, app: 'MundusMaker', name: ${JSON.stringify(name)}, system: '${system}', data: ${JSON.stringify(data)}, ...${more} })], 'x.character.json', { type: 'application/json' })`;
  const portrait = `{ portrait: (() => { const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(5, 5, 20, 20); return c.toDataURL('image/png'); })() }`;
  const picker = `document.querySelector('.view input[type=file]')`;

  await p.choose(picker, file('vtm5', 'Donna', { clan: 'Ventrue' }));
  await p.sees(`toasts.some((x) => x.includes('Donna is a Vampire: The Masquerade character, and this chronicle plays Call of Cthulhu'))`);

  await p.choose(picker, file('coc7', 'Ruth Keller', investigator({ backstory: { traits: 'Never late', description: 'Ink on her cuffs' } }), portrait));
  await p.sees(`document.querySelector('dialog')?.innerText.includes('Librarian')`);
  await p.click(`button('Add to the chronicle')`);
  await p.sees(`location.hash.startsWith('#/ch/') && document.querySelector('.char-head img')`);
  const [ruth] = await rows(ana, 'characters', (q) => q.eq('chronicle_id', chronicle));
  assert.deepEqual([ruth.name, ruth.system, ruth.data.occupation.name, ruth.data.backstory.description], ['Ruth Keller', 'coc7', 'Librarian', 'Ink on her cuffs']);

  await p.ev(`(() => { window.kept = []; const real = URL.createObjectURL; URL.createObjectURL = (blob) => { kept.push(blob); return real.call(URL, blob); }; })()`);
  await p.click(`button('⇩ Export for MundusMaker')`);
  await p.sees('kept.length === 1');
  const out = JSON.parse(await p.ev('kept[0].text()'));
  assert.deepEqual([out.format, out.version, out.name, out.system, out.app], ['mundusmaker.character', 1, 'Ruth Keller', 'coc7', 'Elysium']);
  assert.match(out.portrait, /^data:image\/(png|jpeg|webp);base64,/);
  assert.deepEqual(out.data, ruth.data);

  // the same file again, with changes from another session
  await p.choose(`all('.char-head')[0].querySelectorAll('input[type=file]')[1]`, file('coc7', 'Ruth Keller', { ...out.data, luck: 12 }));
  await p.click(`button('Replace sheet')`);
  await p.sees(`document.querySelector('.sheet input[aria-label="Luck"]').value === '12'`);
  assert.equal((await saved(ana, ruth.id)).luck, 12);
});
