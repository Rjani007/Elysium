// Forms and notes keep what was typed in them until someone decides otherwise, files go where they
// should or leave nothing behind, and what can't be taken back asks first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, play, until } from './helpers.js';
import { chronicleWith, rows } from '../db/helpers.js';

let b;
before(async () => { b = await browser(); });
after(() => b?.close());

const TITLES = `all('dialog h2').map((n) => n.textContent).join(' > ')`;
const ASKS = 'New NPC > Close without saving?';
const pdf = (bytes, name) => `new File(['%PDF-1.4\\n', new Uint8Array(${bytes})], '${name}', { type: 'application/pdf' })`;

/** The storyteller's page on one tab of a new chronicle. */
async function storyteller(t, tab, players = []) {
  const world = await chronicleWith(players);
  const p = await b.open(t, world.st, `#/c/${world.chronicle}/${tab}`);
  return { ...world, p, all: (table) => rows(world.st, table, (q) => q.eq('chronicle_id', world.chronicle)) };
}

test('an NPC form asks before it lets go of what was typed', async (t) => {
  const { p } = await storyteller(t, 'npcs');
  const text = 'Three paragraphs the storyteller has just written.';
  const kept = () => p.ev(`field('Description')?.value`);
  const keep = async (how) => {
    await p.sees(`${TITLES} === '${ASKS}'`).catch((err) => { throw new Error(`${how}: ${err.message}`); });
    await p.click(`button('Keep editing')`);
    await p.sees(`${TITLES} === 'New NPC'`);
    assert.equal(await kept(), text, how);
  };
  await p.click(`button('+ Add an NPC')`);
  await p.click(`field('Description')`);
  await p.type(text);

  await p.key('Escape');
  await keep('Escape');
  for (let i = 0; i < 5; i++) await p.key('Escape'); // impatient, or a phone's Back
  assert.equal(await kept(), text, 'Escape five times');
  if (await p.ev(TITLES) === 'New NPC') await p.key('Escape');
  await keep('Escape five times');
  const outside = async () => { for (const type of ['mousePressed', 'mouseReleased']) await p.mouse(type, 15, 450); };
  await outside();
  await keep('a click outside');
  await p.click(`document.querySelector('dialog .modal-head button')`);
  await keep('the ✕');
  await p.click(`button('Cancel')`);
  await keep('Cancel');
  await p.ev(`document.querySelector('dialog').close()`); // some browsers close it without waiting for an answer
  await keep('closed by the browser');

  await p.key('Escape');
  await p.click(`button('Close without saving')`);
  await p.sees(`${TITLES} === ''`);
});

test('selecting text past the edge of a form, or closing a file picker, leaves it open', async (t) => {
  const { p } = await storyteller(t, 'npcs');
  await p.click(`button('+ Add an NPC')`);
  await p.click(`field('Description')`);
  await p.type('Drag over this');
  const { x, y } = await p.middle(`field('Description')`);
  const drag = async (from, to) => { await p.mouse('mousePressed', ...from); await p.mouse('mouseMoved', ...to); await p.mouse('mouseReleased', ...to); };
  await drag([x, y], [15, y]);
  assert.equal(await p.ev(TITLES), 'New NPC', 'dragged out of it');
  await drag([15, y], [x, y]);
  assert.equal(await p.ev(TITLES), 'New NPC', 'dragged into it');
  await p.cdp('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true });
  await p.click(`field('Portrait')`);
  await p.quiet();
  assert.equal(await p.ev(TITLES), 'New NPC', 'the file picker was closed');
  assert.equal(await p.ev(`field('Description').value`), 'Drag over this');
});

test('a form nobody changed closes at once', async (t) => {
  const { p } = await storyteller(t, 'handouts');
  await p.click(`button('+ Add a handout')`);
  await p.sees(`${TITLES} === 'New handout'`);
  await p.key('Escape');
  await p.sees(`${TITLES} === ''`);
});

test('a handout whose file is too large, or fails to upload, leaves nothing behind', async (t) => {
  const { p, all } = await storyteller(t, 'handouts');
  await p.click(`button('+ Add a handout')`);
  await p.ev(`(() => { const kind = field('Kind'); kind.value = 'pdf'; kind.dispatchEvent(new Event('change')); })()`);
  await p.click(`field('Title')`);
  await p.type('A sealed letter');
  const add = async (says) => {
    const before = await p.ev('toasts.length');
    await p.click(`button('Add handout')`);
    await p.sees(`toasts.length > ${before} && toasts.at(-1).includes(${JSON.stringify(says)})`);
    await p.quiet(500);
    await p.sees(`!button('Add handout').disabled`);
  };
  await p.choose(`field('File')`, pdf(11 * 1024 * 1024, 'too-big.pdf'));
  for (let i = 0; i < 2; i++) await add('10 MB at most');
  assert.deepEqual(await all('handouts'), []);
  await p.choose(`field('File')`, pdf(2000, 'letter.pdf'));
  await p.cdp('Network.setBlockedURLs', { urls: ['*/storage/v1/object/media/*'] });
  for (let i = 0; i < 2; i++) await add('Could not reach the server');
  assert.deepEqual(await all('handouts'), []);
  assert.equal(await p.ev(`field('Title').value`), 'A sealed letter', 'and the form is still there');
  await p.cdp('Network.setBlockedURLs', { urls: [] });
  await p.click(`button('Add handout')`);
  await p.sees(`${TITLES} === ''`);
  const made = await all('handouts');
  assert.deepEqual(made.map((h) => [h.title, h.kind, !!h.file_path]), [['A sealed letter', 'pdf', true]]);
});

test('a handout switched to a written note leaves the picked file out', async (t) => {
  const { p, all } = await storyteller(t, 'handouts');
  await p.click(`button('+ Add a handout')`);
  const kind = (k) => p.ev(`(() => { const box = field('Kind'); box.value = '${k}'; box.dispatchEvent(new Event('change')); })()`);
  await kind('pdf');
  await p.choose(`field('File')`, pdf(2000, 'letter.pdf'));
  await kind('text');
  await p.click(`field('Title')`);
  await p.type('A note after all');
  await p.click(`button('Add handout')`);
  await p.sees(`${TITLES} === ''`);
  assert.deepEqual((await all('handouts')).map((h) => [h.title, h.kind, h.file_path]), [['A note after all', 'text', null]]);
});

test('an NPC dice pool that cannot be read is pointed out, never dropped', async (t) => {
  const { p, all } = await storyteller(t, 'npcs');
  await p.click(`button('+ Add an NPC')`);
  await p.click(`field('Name')`);
  await p.type('The Sheriff');
  await p.click(`field('Quick dice pools')`);
  await p.type('Physical 8\nDominate: 7\nStealth - 9\nShooting nine');
  await p.click(`button('Add NPC')`);
  const note = await p.sees(`all('dialog .form-note')[0]?.textContent`);
  assert.match(note, /“Shooting nine”/);
  assert.doesNotMatch(note, /Physical 8|Stealth/);
  await p.quiet();
  assert.deepEqual(await all('npcs'), [], 'nothing is made until it is right');
  await p.ev(`(() => { const box = field('Quick dice pools'); box.focus(); box.setSelectionRange(box.value.length - 4, box.value.length); })()`);
  await p.type('9');
  await p.sees(`!all('dialog .form-note').length`);
  await p.click(`button('Add NPC')`);
  await p.sees(`${TITLES} === ''`);
  const [{ pools }] = await all('npc_secrets');
  assert.deepEqual(pools.map((x) => `${x.label} ${x.dice}`), ['Physical 8', 'Dominate 7', 'Stealth 9', 'Shooting 9']);
});

test('a new portrait replaces the old one, without what the camera wrote in it', async (t) => {
  const world = await chronicleWith(['Ana']);
  const [ana] = world.players;
  const id = await play(ana, world, 'Isolde');
  const folder = `${world.chronicle}/characters/${id}`;
  const p = await b.open(t, ana, `#/ch/${id}`);
  // a grainy photo, larger as the WebP the site makes of it, with a camera's note (an Exif block) after its first two bytes
  await p.ev(`window.photo = async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 80, height: 80 }), g = c.getContext('2d');
    for (let i = 0; i < 6400; i++) { g.fillStyle = 'hsl(' + Math.random() * 360 + ' 60% 40%)'; g.fillRect(i % 80, Math.floor(i / 80), 1, 1); }
    const jpeg = new Uint8Array(await (await new Promise((done) => c.toBlob(done, 'image/jpeg', .3))).arrayBuffer());
    const note = new TextEncoder().encode('Exif\\0\\0GPS 41.8781 N');
    return new File([jpeg.slice(0, 2), new Uint8Array([0xff, 0xe1, 0, note.length + 2]), note, jpeg.slice(2)], 'photo.jpg', { type: 'image/jpeg' });
  }`);
  let last = null;
  for (let i = 0; i < 2; i++) {
    await p.choose(`document.querySelector('.char-head input[type=file]')`, 'await photo()');
    last = await until(async () => { const [c] = await rows(ana, 'characters'); return c.portrait_path !== last && c.portrait_path; }, 'the new portrait');
    await p.quiet(600);
    const { data: files } = await ana.client.storage.from('media').list(folder);
    assert.deepEqual(files.map((f) => `${folder}/${f.name}`), [last], 'the portrait in use is kept, and only that one');
  }
  await p.sees(`document.querySelector('.portrait.large img')?.naturalWidth === 80`);
  const { data } = await ana.client.storage.from('media').download(last);
  assert.ok(!Buffer.from(await data.arrayBuffer()).includes('GPS'), 'the file does not say where the photo was taken');
});

test('a note whose last save is cut off with the page is kept whole', async (t) => {
  const { p, all } = await storyteller(t, 'notes');
  await p.click(`button('+ New note')`);
  await p.click(`document.querySelector('.note-body')`);
  const leaving = await p.holdBack('PATCH', '*/rest/v1/notes*');
  await p.type('The Prince lied');
  await leaving(); // the save after a pause has gone out, and will never be answered
  await p.type(' about the haven.');
  await p.reload();
  await until(async () => (await all('notes'))[0].body === 'The Prince lied about the haven.', 'the whole note');
});

test('making someone a storyteller asks first, and so does taking it back', async (t) => {
  const { p, all, players: [ben] } = await storyteller(t, 'members', ['Ben']);
  const role = async () => (await all('chronicle_members')).find((m) => m.user_id === ben.id).role;
  await p.click(`button('Make storyteller')`);
  await p.sees(`${TITLES} === 'Make Ben a storyteller?'`);
  assert.match(await p.ev(`document.querySelector('dialog').innerText`), /every sheet.*private rolls and whispers.*lose their seat/s);
  await p.click(`button('Cancel')`);
  await p.quiet();
  assert.equal(await role(), 'player');
  await p.click(`button('Make storyteller')`);
  await p.sees(`${TITLES} === 'Make Ben a storyteller?'`);
  await p.click(`all('dialog .btn-danger')[0]`);
  await until(async () => await role() === 'storyteller', 'the new role');
  await p.click(`button('Make player')`);
  await p.sees(`${TITLES} === 'Make Ben a player?'`);
  await p.click(`all('dialog .btn-primary')[0]`);
  await until(async () => await role() === 'player', 'the old role');
});
