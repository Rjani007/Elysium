// The live table: your sheet and dice tray, the shared feed of rolls and chat, the coterie,
// revealed Kindred and handouts, your notes, and the music. Everything arrives through one
// realtime channel, and the database's row level security decides what each browser is sent.

import { sb, q, call, currentUser, syncClock } from '../supa.js';
import {
  el, fail, toast, stored, compareNames, initials, confirmDialog, promptDialog, fmtTime, ifChanged, patchChildren, same, swap,
} from '../util.js';
import { goLive, liveRows, oneAtATime } from '../live.js';
import { go } from '../main.js';
import { loadGame } from '../games.js';
import { sheetView, sheetArrived } from '../sheet.js';
import { musicDock } from '../music.js';
import { npcCard, openHandout, editNpc, editHandout, HANDOUT_ICON } from '../library.js';
import { revealControl } from '../reveal.js';
import { mediaImg } from '../media.js';
import { notesPanel } from '../notes.js';
import { draftOf } from './create.js';

const FEED_SIZE = 80;
const CHAT_SIZE = 100;

export async function render(root, tableId) {
  const me = currentUser();
  const [table] = await q(sb.from('game_tables').select('*').eq('id', tableId));
  if (!table) throw new Error("This table doesn't exist, or you aren't seated at it. Ask whoever runs the game for an invite link.");
  const chronicleId = table.chronicle_id;
  const [[chronicle], [membership]] = await Promise.all([
    q(sb.from('chronicles').select('id, name, system').eq('id', chronicleId)),
    q(sb.from('chronicle_members').select('role').eq('chronicle_id', chronicleId).eq('user_id', me.id)),
  ]);
  const isST = membership?.role === 'storyteller';
  const game = await loadGame(chronicle?.system);
  syncClock().catch(() => {});

  const s = {
    rolls: liveRows(FEED_SIZE), messages: liveRows(CHAT_SIZE), roster: [], characters: [], npcs: [], handouts: [], secrets: new Map(),
    reveals: [], tables: [], members: [], tableState: null, presence: [], tracks: [],
    active: stored(`as:${tableId}`) || null, // ST: 'npc:<id>' | '<character id>' | null
    sideTab: stored('side-tab') || 'coterie', mobileTab: 'feed', spotlightSeen: 0,
    storytellers: [], unread: false,
  };
  let sheet = null, gone = false;

  // ---------- data ----------

  // When the live feed last brought each character and the table's state: a page asked for
  // before that is older, and must not put it back.
  const heard = new Map();
  const heardSince = (id, asked) => (heard.get(id) ?? 0) >= asked;

  const newest = (from, limit) => async () =>
    (await q(sb.from(from).select('*').eq('table_id', tableId).order('created_at', { ascending: false }).limit(limit))).reverse();
  const loadRolls = () => s.rolls.load(newest('rolls', FEED_SIZE));
  const loadMessages = () => s.messages.load(newest('messages', CHAT_SIZE));
  const loadRoster = oneAtATime(async () => {
    try {
      s.roster = await call('table_roster', { p_table: tableId });
    } catch (err) {
      if (err.temporary) throw err;
      s.roster = []; // refused: this player isn't at the table any more
    }
  });
  const loadCharacters = oneAtATime(async () => {
    const asked = Date.now();
    const query = sb.from('characters').select('*').eq('chronicle_id', chronicleId);
    s.characters = (await q(isST ? query : query.eq('owner_id', me.id))).map((row) => {
      const held = s.characters.find((c) => c.id === row.id);
      if (held && !heardSince(row.id, asked)) takeIn(held, row, asked);
      return held || row;
    }).sort((a, b) => compareNames(a.name, b.name));
  });
  // a character stays the same object while the page is open: the sheet on screen writes into it
  function takeIn(c, { data, ...rest }, since = null) {
    Object.assign(c, rest);
    if (data) sheetArrived(c, data, since); // the live feed leaves out a long sheet that didn't change
  }
  const loadLibrary = oneAtATime(async () => {
    const [npcs, handouts, reveals] = await Promise.all([
      q(sb.from('npcs').select('*').eq('chronicle_id', chronicleId)),
      q(sb.from('handouts').select('*').eq('chronicle_id', chronicleId).order('created_at', { ascending: false })),
      q(sb.from('reveals').select('*').eq('chronicle_id', chronicleId)),
    ]);
    s.npcs = npcs.sort((a, b) => compareNames(a.name, b.name));
    s.handouts = handouts;
    s.reveals = reveals;
    if (isST) {
      const secrets = await q(sb.from('npc_secrets').select('*').eq('chronicle_id', chronicleId));
      s.secrets = new Map(secrets.map((x) => [x.npc_id, x]));
    }
  });
  async function loadStoryteller() {
    if (!isST) return;
    const [tables, members, tracks] = await Promise.all([
      q(sb.from('game_tables').select('id, name').eq('chronicle_id', chronicleId).order('created_at')),
      q(sb.from('chronicle_members').select('user_id, role, profile:profiles(display_name)').eq('chronicle_id', chronicleId)),
      q(sb.from('tracks').select('*').eq('chronicle_id', chronicleId).order('mood').order('title')),
    ]);
    s.tables = tables;
    s.members = members.map((m) => ({ ...m, display_name: m.profile?.display_name || 'Player' }));
    s.tracks = tracks;
  }
  async function loadState() {
    const asked = Date.now();
    const [row] = await q(sb.from('table_state').select('*').eq('table_id', tableId));
    if (!heardSince(tableId, asked)) s.tableState = row || null;
  }
  // everyone at the table can whisper to the storytellers, so everyone loads who they are
  async function loadStorytellers() {
    const rows = await q(sb.from('chronicle_members').select('user_id, profile:profiles(display_name)').eq('chronicle_id', chronicleId).eq('role', 'storyteller'));
    s.storytellers = rows.map((m) => ({ user_id: m.user_id, display_name: m.profile?.display_name || game.teller }));
  }
  async function loadAll() {
    await Promise.all([loadRolls(), loadMessages(), loadRoster(), loadStorytellers(), loadCharacters(), loadLibrary(), loadStoryteller(), loadState()]);
  }
  await loadAll();

  // ---------- who am I rolling as ----------

  const mySeat = () => s.roster.find((r) => r.user_id === me.id);
  function activeCharacter() {
    if (isST) return s.active && !s.active.startsWith('npc:') ? s.characters.find((c) => c.id === s.active) || null : null;
    const id = mySeat()?.character_id;
    return id ? s.characters.find((c) => c.id === id) || null : null;
  }
  const activeNpc = () => (isST && s.active?.startsWith('npc:') ? s.npcs.find((n) => n.id === s.active.slice(4)) || null : null);
  // rolls name an NPC only once it is revealed to this table (public.roller_name)
  const namedHere = (npc) => s.reveals.some((r) => r.npc_id === npc.id && r.table_id === tableId);
  function rollAs(value) {
    s.active = value || null;
    stored(`as:${tableId}`, s.active);
    dice.reset();
    drawSheetPane();
    dice.draw();
  }

  // ---------- layout ----------

  const feed = el('div', { class: 'feed', role: 'log', 'aria-label': 'Rolls and chat', 'aria-live': 'polite' });
  const sheetPane = el('aside', { class: 'pane pane-sheet', 'aria-label': 'Sheet' });
  const tray = el('div', { class: 'tray' });
  const side = el('aside', { class: 'pane pane-side', 'aria-label': 'Table' });
  // the chat box sits between the feed and the dice tray; Enter sends, Shift+Enter starts a new line
  const chatInput = el('textarea', {
    class: 'chat-input', rows: 1, maxlength: 1000, placeholder: 'Message the table…', 'aria-label': 'Message',
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); } },
    oninput: () => fitChatInput(),
  });
  const chatTo = el('select', { class: 'chat-to', 'aria-label': 'Send to', title: 'Send to', onchange: () => drawWhisper() });
  const chatForm = el('form', { class: 'chat-form', onsubmit: (e) => { e.preventDefault(); sendMessage(); } },
    chatTo, chatInput, el('button', { class: 'btn btn-small', type: 'submit' }, 'Send'));
  const notes = notesPanel(chronicleId);
  const notesBody = el('div', { class: 'side-body' }, notes.node);
  // below this width the feed is one of the tabs, so a message can arrive while it is hidden
  const narrow = window.matchMedia('(max-width: 1100px)');
  const presence = el('div', { class: 'presence', 'aria-label': 'Who is here' });
  const music = musicDock({ controls: isST ? musicControls() : null });
  // on a phone the sheet and the tray are different tabs: a picked pool can be rolled from the sheet
  const floatRoll = el('button', { class: 'btn btn-primary float-roll', onclick: () => { showTab('feed'); dice.roll(); } });
  const tableName = el('h1', {}, table.name);
  const shell = el('div', { class: `table-app mobile-${s.mobileTab}` },
    el('header', { class: 'table-top' },
      el('a', { class: 'back', href: `#/c/${chronicleId}`, title: 'Back to the chronicle' }, '←', el('span', {}, chronicle?.name || 'Chronicle')),
      tableName,
      isST ? el('button', { class: 'icon-btn small', title: 'Rename this table', 'aria-label': 'Rename this table', onclick: () => renameTable() }, '✎') : null,
      presence,
      isST ? el('span', { class: 'badge badge-storyteller' }, game.teller) : null),
    el('div', { class: 'table-grid' }, sheetPane, el('section', { class: 'pane pane-feed' }, feed, chatForm, tray), side),
    el('nav', { class: 'mobile-tabs' }, [['sheet', 'Sheet'], ['feed', 'Feed'], ['side', 'Table']].map(([key, label]) =>
      el('button', { class: key === s.mobileTab ? 'active' : '', onclick: () => showTab(key) }, label))),
    music.node, floatRoll);
  root.append(shell);
  // the dock floats over the layout; the panes leave room for it (--music-h in app.css)
  const fit = new ResizeObserver(() => {
    shell.classList.toggle('has-music', !music.node.hidden);
    shell.style.setProperty('--music-h', `${music.node.hidden ? 0 : music.node.offsetHeight}px`);
  });
  fit.observe(music.node);
  function drawMobileTabs() {
    shell.querySelectorAll('.mobile-tabs button').forEach((b, i) => {
      const key = ['sheet', 'feed', 'side'][i];
      b.classList.toggle('active', key === s.mobileTab);
      b.classList.toggle('unread', key === 'feed' && s.unread);
    });
  }
  async function renameTable() {
    const n = await promptDialog('Rename table', { value: table.name, maxlength: 60 });
    if (!n || n === table.name) return;
    try {
      await q(sb.from('game_tables').update({ name: n }).eq('id', tableId));
      table.name = n;
      tableName.textContent = n;
      const listed = s.tables.find((t) => t.id === tableId);
      if (listed) listed.name = n;
      drawSide();
    } catch (err) { fail(err); }
  }
  // on a phone each pane is a tab: show the one that answers what was just tapped
  function showTab(tab) {
    s.mobileTab = tab;
    if (tab === 'feed') s.unread = false;
    shell.className = `table-app mobile-${tab}`;
    drawMobileTabs();
  }

  // ---------- sheet pane ----------

  const drawSheetPane = ifChanged(() => {
    const c = activeCharacter(), npc = activeNpc();
    return [
      c && [c.id, c.name, c.portrait_path], // the sheet itself keeps up on its own
      npc && [npc, s.secrets.get(npc.id), namedHere(npc)],
      isST ? [s.active, s.npcs.map((n) => [n.id, n.name]), s.roster] : !c && s.characters.map((ch) => [ch.id, ch.name]),
    ];
  }, () => {
    sheet?.destroy();
    sheet = null;
    const parts = [];
    if (isST) {
      const sel = el('select', { 'aria-label': 'Roll as' },
        el('option', { value: '' }, `The ${game.teller} (free dice)`),
        s.npcs.length ? el('optgroup', { label: 'NPCs' }, s.npcs.map((n) => el('option', { value: `npc:${n.id}`, selected: s.active === `npc:${n.id}` }, n.name))) : null,
        el('optgroup', { label: 'Characters at this table' }, s.roster.filter((r) => r.character_id).map((r) =>
          el('option', { value: r.character_id, selected: s.active === r.character_id }, `${r.character_name} (${r.display_name})`))));
      sel.addEventListener('change', () => rollAs(sel.value));
      parts.push(el('label', { class: 'field' }, el('span', {}, 'Roll as'), sel));
    }
    const c = activeCharacter();
    const npc = activeNpc();
    if (c) {
      parts.push(el('div', { class: 'sheet-who' },
        el('div', { class: 'portrait small' }, c.portrait_path ? mediaImg(c.portrait_path, { alt: '' }) : el('span', {}, game.icon)),
        el('div', {}, el('h2', {}, c.name), el('a', { class: 'small', href: `#/ch/${c.id}` }, 'Full sheet ↗'))));
      sheet = sheetView(c, { editable: true, compact: true, ...dice.sheet, onChange: () => dice.draw() });
      parts.push(sheet.node);
    } else if (npc) {
      const { notes: hidden } = s.secrets.get(npc.id) || {};
      parts.push(npcCard(npc, game, el('div', { class: 'stack-tight' },
        dice.npc(npc),
        el('p', { class: 'muted small' }, namedHere(npc) ? 'Revealed to this table, so its rolls carry its name.'
          : `🔒 Not revealed to this table, so players see its rolls as "The ${game.teller}". Tick "Show the name" on a roll to name it anyway.`),
        hidden ? el('details', {}, el('summary', {}, '🔒 Notes'), el('p', { class: 'small pre' }, hidden)) : null,
        el('button', { class: 'link-btn', onclick: () => editNpc(chronicle, npc, refreshLibrary) }, 'Edit NPC'))));
    } else if (isST) {
      parts.push(el('p', { class: 'muted small' }, `Rolling free dice as the ${game.teller}. Pick an NPC above to roll as them. Players see the name if the NPC was revealed to this table, or if you tick "Show the name".`));
    } else {
      const mine = s.characters;
      parts.push(el('div', { class: 'stack' },
        el('h2', {}, 'Who are you playing?'),
        mine.length ? mine.map((ch) => el('button', {
          class: 'btn btn-wide',
          onclick: async () => { try { await call('choose_character', { p_table: tableId, p_character: ch.id }); await loadRoster(); drawAll(); } catch (err) { fail(err); } },
        }, ch.name)) : el('p', { class: 'muted' }, 'You have no character in this chronicle yet.'),
        el('a', { class: `btn${mine.length ? '' : ' btn-primary'}`, href: `#/c/${chronicleId}/create` }, draftOf(chronicleId) ? 'Continue your new character' : '+ Create a character'),
        el('a', { class: 'btn', href: `#/c/${chronicleId}/characters` }, '⇪ Import a character')));
    }
    if (c && !isST) {
      parts.push(el('button', {
        class: 'link-btn small',
        onclick: async () => { try { await call('choose_character', { p_table: tableId, p_character: null }); await loadRoster(); drawAll(); } catch (err) { fail(err); } },
      }, 'Play a different character'));
    }
    sheetPane.replaceChildren(...parts);
  });

  // ---------- dice tray ----------

  // The game's part of the page (v5table.js, coctable.js): it fills the tray, and draws what a
  // roll shows. It is lent the rest of the page through these.
  const dice = game.table({
    tableId, tray, isST, me: me.id,
    character: activeCharacter, npc: activeNpc, secret: (npc) => s.secrets.get(npc.id) || {}, namedHere,
    held: (id) => s.characters.find((c) => c.id === id), // a character this browser has the sheet of
    sheet: () => sheet, showTab, withDice, addRoll, drawFeed: () => drawFeed(),
    superseded: (roll) => s.rolls.set({ ...roll, rerolled: true }),
    // what a press on the phone's floating button would roll: something picked on the sheet, or null
    ready(text) { floatRoll.toggleAttribute('data-ready', !!text); if (text) floatRoll.textContent = text; },
  });

  // One roll at a time, and the database rolls from the sheet it has: what was just changed on
  // this one goes first.
  async function withDice(fn) {
    if (tray.classList.contains('busy')) return;
    tray.classList.add('busy');
    try { await sheet?.flush(); await fn(); } catch (err) { fail(err); } finally { tray.classList.remove('busy'); }
  }

  function addRoll(r, fresh = true) {
    const isNew = s.rolls.set(r);
    drawFeed(fresh && isNew ? r.id : null);
  }

  // ---------- feed ----------

  // Each roll and message keeps its place in the page until something it shows has changed: a
  // Difficulty half typed on one card survives the next roll, and a screen reader hears only news.
  const cards = new Map(); // id -> { row, also, node }
  const nothingYet = el('p', { class: 'muted center feed-empty' }, 'No rolls or messages yet.');
  /** The card for `row`; `also` is whatever it shows besides the row. */
  function card(row, also, build) {
    const held = cards.get(row.id);
    const key = JSON.stringify(also);
    if (held?.row === row && held.also === key) return held.node;
    const node = build();
    if (held) swap(held.node, node);
    cards.set(row.id, { row, also: key, node });
    return node;
  }
  const npcNamed = (id) => s.npcs.find((n) => n.id === id)?.name;

  function drawFeed(freshId = null) {
    const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
    const items = [...s.rolls.all(), ...s.messages.all()].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const nodes = items.map((r) => (s.messages.has(r.id) ? card(r, [isStoryteller(r.user_id), r.to_user && personName(r.to_user)], () => chatLine(r))
      : card(r, [isST && r.npc_id && npcNamed(r.npc_id), dice.cardState(r)], () => dice.card(r, {
        me: me.id, isST, fresh: r.id === freshId, npcName: isST ? npcNamed : null, gms: game.gms,
      }))));
    patchChildren(feed, items.length ? nodes : [nothingYet]);
    for (const id of cards.keys()) if (!s.rolls.has(id) && !s.messages.has(id)) cards.delete(id);
    if (nearBottom || freshId) feed.scrollTop = feed.scrollHeight;
  }

  // ---------- chat ----------

  const isStoryteller = (id) => s.storytellers.some((p) => p.user_id === id);
  function personName(id) {
    const st = s.storytellers.find((p) => p.user_id === id);
    if (st) return st.display_name;
    const r = s.roster.find((x) => x.user_id === id);
    return r ? r.character_name || r.display_name : 'someone';
  }

  // A storyteller also reads the whispers between players (the messages policy). Only their
  // own screen says so: players see nothing that tells them who else reads a whisper.
  const overheard = (m) => m.to_user && m.user_id !== me.id && m.to_user !== me.id;

  function chatLine(m) {
    const mine = m.user_id === me.id;
    const whisper = m.to_user ? (m.to_user === me.id ? 'whispers to you' : `to ${personName(m.to_user)}`) : '';
    return el('div', { class: `chat${mine ? ' chat-mine' : ''}${m.to_user ? ' chat-whisper' : ''}` },
      el('div', { class: 'chat-head' },
        el('span', { class: 'chat-who' }, m.character_name || m.who),
        m.character_name ? el('span', { class: 'muted small' }, m.who) : null,
        isStoryteller(m.user_id) ? el('span', { class: 'chat-st' }, game.teller) : null,
        whisper ? el('span', {
          class: 'chat-to-label',
          title: overheard(m) ? `A whisper between players: ${game.gms} see every whisper, players only their own.` : null,
        }, `🔒 ${whisper}`) : null,
        el('span', { class: 'chat-meta' },
          el('time', { class: 'chat-time', datetime: m.created_at }, fmtTime(m.created_at)),
          mine || isST ? el('button', { class: 'chat-del', type: 'button', title: 'Delete this message', 'aria-label': 'Delete this message', onclick: () => deleteMessage(m) }, '×') : null)),
      el('p', { class: 'chat-body' }, m.body));
  }

  // "Everyone at the table", or a whisper to one person here
  const whisperTo = () => [
    ...s.storytellers.filter((p) => p.user_id !== me.id).map((p) => [p.user_id, `${p.display_name} (${game.teller})`]),
    ...s.roster.filter((r) => r.user_id !== me.id && !isStoryteller(r.user_id))
      .map((r) => [r.user_id, r.character_name ? `${r.character_name} (${r.display_name})` : r.display_name]),
  ];
  const drawChatTo = ifChanged(whisperTo, () => {
    const keep = chatTo.value;
    const people = whisperTo();
    chatTo.replaceChildren(el('option', { value: '' }, 'Everyone'),
      people.length ? el('optgroup', { label: 'Whisper to' }, people.map(([id, label]) => el('option', { value: id }, `🔒 ${label}`))) : null);
    chatTo.value = people.some(([id]) => id === keep) ? keep : '';
    drawWhisper();
  });
  // a whisper stays picked for the next message too, so the box says plainly who it goes to
  function drawWhisper() {
    chatInput.placeholder = chatTo.value ? `Whisper to ${personName(chatTo.value)}…` : 'Message the table…';
    chatForm.classList.toggle('whispering', !!chatTo.value);
  }

  function fitChatInput() {
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 120)}px`;
    chatInput.style.overflowY = chatInput.scrollHeight > 120 ? 'auto' : 'hidden';
  }

  let sending = false;
  async function sendMessage() {
    const body = chatInput.value.trim();
    if (!body || sending) return;
    sending = true;
    try {
      addMessage(await call('send_message', { p_table: tableId, p_body: body, p_to: chatTo.value || null }));
      chatInput.value = '';
      fitChatInput();
    } catch (err) { fail(err); } finally { sending = false; chatInput.focus(); }
  }

  function addMessage(m, live = false) {
    const isNew = s.messages.set(m);
    if (isNew && live && m.user_id !== me.id && feedHidden()) {
      markUnread();
      if (m.to_user === me.id) toast(`🔒 ${m.character_name || m.who} whispered to you.`);
    }
    // your own message brings the feed to the bottom; someone else's only if you were there already
    drawFeed(isNew && m.user_id === me.id ? m.id : null);
  }
  const feedHidden = () => narrow.matches && s.mobileTab !== 'feed';
  function markUnread() {
    s.unread = true;
    drawMobileTabs();
  }

  async function deleteMessage(m) {
    const from = m.character_name || m.who;
    const question = m.user_id === me.id ? 'Delete your message?'
      // it vanishes from both players' feeds, which gives away who else reads whispers
      : overheard(m) ? `Delete this whisper from ${from} to ${personName(m.to_user)}? It disappears for both of them, which may show them that ${game.gms} read whispers.`
      : `Delete this message from ${from}?`;
    if (!await confirmDialog(question, { ok: 'Delete', danger: true })) return;
    try {
      await q(sb.from('messages').delete().eq('id', m.id));
      s.messages.delete(m.id);
      drawFeed();
    } catch (err) { fail(err); }
  }

  // ---------- side panel ----------

  const sideShows = {
    coterie: () => [s.roster, s.presence], notes: () => null, music: () => [s.tableState?.music, s.tracks],
    kindred: () => [s.npcs, s.reveals, s.tables, s.members], handouts: () => [s.handouts, s.reveals, s.tables, s.members],
  };
  const drawSide = ifChanged(() => [s.sideTab, visibleHandouts().length, sideShows[s.sideTab]?.()], () => {
    const tabs = [['coterie', game.party], ['kindred', game.cast], ['handouts', 'Handouts'], ['notes', 'Notes'], ...(isST ? [['music', 'Music']] : [])];
    if (!tabs.some(([k]) => k === s.sideTab)) s.sideTab = 'coterie';
    const nav = el('nav', { class: 'tabs tabs-small', role: 'tablist' }, tabs.map(([k, label]) => el('button', {
      role: 'tab', class: k === s.sideTab ? 'active' : '', 'aria-selected': String(k === s.sideTab),
      onclick: () => {
        const opening = k === 'notes' && s.sideTab !== 'notes';
        s.sideTab = k;
        stored('side-tab', k);
        drawSide();
        if (opening) notes.refresh();
      },
    }, label, k === 'handouts' && !isST ? ` ${visibleHandouts().length || ''}` : '')));
    if (s.sideTab === 'notes') {
      // a note being written keeps its text, cursor and focus: only the tabs above it redraw
      if (side.lastChild === notesBody) side.firstChild.replaceWith(nav);
      else side.replaceChildren(nav, notesBody);
      return;
    }
    side.replaceChildren(nav, el('div', { class: 'side-body' }, ({ coterie, kindred, handouts: handoutsTab, music: musicTab })[s.sideTab]()));
  });

  const online = (userId) => s.presence.some((p) => p.user_id === userId);
  function coterie() {
    const sts = s.presence.filter((p) => p.role === 'storyteller');
    return el('div', { class: 'stack-tight' },
      sts.map((p) => el('div', { class: 'member' }, el('span', { class: 'avatar st' }, initials(p.name)), el('span', {}, p.name, el('span', { class: 'muted small' }, ` (${game.teller})`)))),
      s.roster.map((r) => el('div', { class: `member${online(r.user_id) ? ' online' : ''}` },
        el('span', { class: 'portrait tiny' }, r.portrait_path ? mediaImg(r.portrait_path, { alt: '' }) : el('span', {}, initials(r.character_name || r.display_name))),
        el('span', {},
          el('strong', {}, r.character_name || 'No character chosen'),
          el('span', { class: 'muted small' }, ` ${r.clan ? `${r.clan}, ` : ''}${r.display_name}`)),
        el('span', { class: 'dot-online', title: online(r.user_id) ? 'Here now' : 'Away' }))),
      !s.roster.length ? el('p', { class: 'muted small' }, 'Nobody is seated here yet. Share this table\'s invite link from the chronicle page.') : null);
  }

  const revealedHere = (kind, id) => s.reveals.filter((r) => (kind === 'npc' ? r.npc_id : r.handout_id) === id);
  const revealCtx = () => ({ chronicle: chronicleId, tables: s.tables, members: s.members });
  // row level security already limits players to what was revealed to them
  const visibleNpcs = () => s.npcs;
  const visibleHandouts = () => s.handouts;

  function kindred() {
    const list = visibleNpcs();
    return el('div', { class: 'stack' },
      isST ? el('button', { class: 'btn btn-small', onclick: () => editNpc(chronicle, null, refreshLibrary) }, '+ New NPC') : null,
      list.length ? list.map((n) => npcCard(n, game, isST ? el('div', { class: 'stack-tight' },
        revealControl(revealCtx(), { kind: 'npc', id: n.id }, revealedHere('npc', n.id), refreshLibrary),
        el('div', { class: 'row' },
          el('button', { class: 'link-btn small', onclick: () => { rollAs(`npc:${n.id}`); showTab('sheet'); } }, 'Roll as'),
          el('button', { class: 'link-btn small', onclick: () => editNpc(chronicle, n, refreshLibrary) }, 'Edit'))) : null))
        : el('p', { class: 'muted small' }, isST ? 'No NPCs yet.' : 'Nobody has been revealed to you yet.'));
  }

  function handoutsTab() {
    const list = visibleHandouts();
    return el('div', { class: 'stack' },
      isST ? el('button', { class: 'btn btn-small', onclick: () => editHandout(chronicleId, null, refreshLibrary) }, '+ New handout') : null,
      list.length ? el('div', { class: 'list' }, list.map((h) => el('div', { class: 'list-row column' },
        el('button', { class: 'list-main', onclick: () => openHandout(h).catch(fail) }, el('span', { class: 'list-icon' }, HANDOUT_ICON[h.kind]), el('strong', {}, h.title)),
        isST ? revealControl(revealCtx(), { kind: 'handout', id: h.id }, revealedHere('handout', h.id), refreshLibrary) : null,
        isST ? el('button', {
          class: 'btn btn-small', title: 'Reveals it to this table and opens it on every screen',
          onclick: async () => { try { await call('spotlight_handout', { p_table: tableId, p_handout: h.id }); toast('Shown to the table.'); } catch (err) { fail(err); } },
        }, '📣 Show everyone now') : null)))
        : el('p', { class: 'muted small' }, isST ? 'No handouts yet.' : 'Nothing has been handed to you yet.'));
  }

  function musicTab() {
    const now = s.tableState?.music;
    return el('div', { class: 'stack' },
      now ? el('p', { class: 'small' }, `${now.playing ? 'Playing' : 'Paused'}: `, el('strong', {}, now.title || now.videoId)) : el('p', { class: 'muted small' }, 'Nothing playing.'),
      s.tracks.length ? el('div', { class: 'list' }, groupByMood(s.tracks).map(([mood, tracks]) => el('div', { class: 'stack-tight' },
        mood ? el('h4', {}, mood) : null,
        tracks.map((t) => el('div', { class: 'list-row' },
          el('span', { class: 'list-main' }, el('span', { class: 'list-icon' }, now?.videoId === t.video_id ? '♫' : '♪'), t.title),
          el('button', {
            class: 'btn btn-small', onclick: async () => {
              try { await call('set_music', { p_table: tableId, p_action: 'play', p_video: t.video_id, p_title: t.title }); } catch (err) { fail(err); }
            },
          }, '▶ Play')))))) : el('p', { class: 'muted small' }, 'No tracks yet.'),
      el('a', { class: 'link-btn small', href: `#/c/${chronicleId}/music` }, 'Edit the playlist ↗'),
      el('p', { class: 'muted small' }, 'Players press Listen once; browsers don\'t let a page start sound by itself.'));
  }
  const groupByMood = (tracks) => {
    const groups = new Map();
    for (const t of tracks) { if (!groups.has(t.mood)) groups.set(t.mood, []); groups.get(t.mood).push(t); }
    return [...groups.entries()];
  };

  function musicControls() {
    const act = (action, extra = {}) => call('set_music', { p_table: tableId, p_action: action, ...extra }).catch(fail);
    return {
      pause: () => act('pause'), resume: () => act('resume'), stop: () => act('stop'),
      restart: () => act('seek', { p_position: 0 }), loop: (on) => act('loop', { p_loop: on }),
    };
  }

  async function refreshLibrary() {
    try { await loadLibrary(); } catch { return; } // offline: the next catch-up brings it
    if (gone) return;
    drawSide();
    drawSheetPane();
    dice.draw();
    drawFeed();
  }

  function drawPresence() {
    const people = [...new Map(s.presence.map((p) => [p.user_id, p])).values()];
    presence.replaceChildren(...people.map((p) => el('span', { class: `avatar${p.role === 'storyteller' ? ' st' : ''}`, title: `${p.name}${p.role === 'storyteller' ? ` (${game.teller})` : ''}` }, initials(p.name))));
  }

  let playing; // what the music dock was last told
  function applyState() {
    const now = s.tableState?.music || null;
    if (!same(now, playing)) music.apply(playing = now);
    const spot = s.tableState?.spotlight;
    if (spot && spot.at > s.spotlightSeen) {
      const fresh = s.spotlightSeen > 0 || Date.now() - spot.at < 90 * 1000;
      s.spotlightSeen = spot.at;
      const h = s.handouts.find((x) => x.id === spot.handoutId);
      if (fresh && h) openHandout(h).catch(() => {});
    }
  }

  function drawAll() {
    drawSheetPane();
    dice.draw();
    drawFeed();
    drawChatTo();
    drawSide();
    if (s.sideTab === 'notes') notes.refresh();
    drawPresence();
  }
  drawAll();
  s.spotlightSeen = s.tableState?.spotlight?.at && Date.now() - s.tableState.spotlight.at < 90 * 1000 ? 0 : (s.tableState?.spotlight?.at || 0);
  applyState();

  // ---------- realtime ----------

  // The database answers only people who are at the table, so an unseated player's roster is empty.
  function unseated() {
    if (isST || mySeat()) return false;
    toast('You are no longer seated at this table.');
    go(`#/c/${chronicleId}`);
    return true;
  }

  const on = (event, table, filter, hear) => channel.on('postgres_changes', { event, schema: 'public', table, ...(filter && { filter }) }, hear);
  const channel = sb.channel(`table:${tableId}`, { config: { presence: { key: me.id } } })
    .on('presence', { event: 'sync' }, () => {
      s.presence = Object.values(channel.presenceState()).flat();
      drawPresence();
      drawSide();
    });
  const here = `table_id=eq.${tableId}`, inChronicle = `chronicle_id=eq.${chronicleId}`;
  on('INSERT', 'rolls', here, ({ new: r }) => addRoll(r));
  on('UPDATE', 'rolls', here, ({ new: r }) => addRoll(r, false));
  on('UPDATE', 'table_state', here, async ({ new: st }) => {
    heard.set(tableId, Date.now());
    s.tableState = st;
    if (st.spotlight && !s.handouts.some((h) => h.id === st.spotlight.handoutId)) await loadLibrary().catch(() => {});
    if (gone) return;
    applyState();
    drawSide();
  });
  on('INSERT', 'messages', here, ({ new: m }) => addMessage(m, true));
  on('*', 'seats', here, async () => {
    await loadRoster().catch(() => {});
    if (gone || unseated()) return;
    // someone may have just made the character they sat down with
    const unknown = (r) => r.character_id && (isST || r.user_id === me.id) && !s.characters.some((c) => c.id === r.character_id);
    if (s.roster.some(unknown)) await loadCharacters().catch(() => {});
    drawSheetPane(); dice.draw(); drawSide(); drawChatTo();
  });
  on('UPDATE', 'characters', inChronicle, ({ new: c }) => {
    const held = s.characters.find((x) => x.id === c.id);
    if (!held) return;
    heard.set(c.id, Date.now());
    takeIn(held, c);
    drawSheetPane();
    dice.draw();
  });
  // A deleted row carries only its id, and never passes a filter: these hear every table's
  // deletions, and act only on what is held here.
  on('DELETE', 'messages', null, ({ old }) => { if (s.messages.delete(old?.id)) drawFeed(); });
  for (const kind of ['npcs', 'handouts', 'reveals']) {
    on('*', kind, inChronicle, refreshLibrary);
    on('DELETE', kind, null, ({ old }) => { if (loadLibrary.busy() || s[kind].some((x) => x.id === old?.id)) refreshLibrary(); });
  }

  const endLive = goLive(channel, async () => {
    const seen = new Set(s.messages.all().map((m) => m.id));
    await loadAll();
    if (gone || unseated()) return;
    drawAll();
    applyState();
    if (feedHidden() && s.messages.all().some((m) => !seen.has(m.id) && m.user_id !== me.id)) markUnread();
  }, () => channel.track({ user_id: me.id, name: me.displayName, role: isST ? 'storyteller' : 'player' }));

  return () => {
    gone = true;
    endLive();
    fit.disconnect();
    sheet?.destroy();
    notes.destroy();
    music.destroy();
    sb.removeChannel(channel);
  };
}
