// Call of Cthulhu names and arithmetic, shared by the sheet, the dice tray and the importers.
// An investigator has the same shape as a coc7 sheet in MundusMaker, so character files work in
// both, and the creation rules are MundusMaker's as well (mundus/sheets/cocrules.js). The app
// holds names and numbers, no rules text. The database (supabase/migrations) makes the rolls;
// the helpers here only preview them.

import { compareNames, gameLists, int } from './util.js';
import { BACKSTORY, CHARS, CHAR_NAMES, baseOf, defaults, derive, freeRefs, groupOf, isModern, moneyFor, refName, specNames, weaponRow } from './mundus/sheets/cocrules.js';

export { BACKSTORY, CHARS, CHAR_NAMES, defaults as blankSheet, derive, freeRefs, groupOf, isModern, moneyFor, refName, specNames, weaponRow };

/** Skills, occupations and weapons (site/data/coc7.json). games.js calls loadCatalog() before anything uses it. */
export let catalog = null;
export const setCatalog = (data) => { catalog = data; };
export async function loadCatalog() { if (!catalog) setCatalog(await gameLists('coc7.json')); }

export const CONDITIONS = [['majorWound', 'Major wound'], ['unconscious', 'Unconscious'], ['dying', 'Dying'],
  ['tempInsane', 'Temporary insanity'], ['indefInsane', 'Indefinite insanity']];
/** The backstory entries that can be an investigator's key connection. */
export const KEY_CONNECTIONS = BACKSTORY.slice(0, 6);

// Top-level keys the database accepts (public.coc_value); anything else is dropped on save.
export const TEXT_KEYS = ['era', 'player', 'sex', 'residence', 'birthplace', 'ownLanguage', 'damageBonus', 'cash', 'spendingLevel', 'assets', 'keyConnection', 'notes'];
export const LIST_KEYS = ['skills', 'weapons', 'gear', 'fellows'];

const alike = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
/** Lists that may hold old-style plain text: gear, fellow investigators */
export const names = (list) => (Array.isArray(list) ? list : []).map((x) => String((typeof x === 'object' ? x?.name : x) ?? '').trim()).filter(Boolean);
const listOf = (d, key) => (Array.isArray(d?.[key]) ? d[key].filter((x) => x && typeof x === 'object') : []);

export const half = (v) => Math.floor(v / 2);
export const fifth = (v) => Math.floor(v / 5);

export const DIFFICULTIES = [[1, 'Regular'], [2, 'Hard'], [3, 'Extreme']];
/** What a roll must come under or meet. */
export const needed = (value, difficulty) => (difficulty === 3 ? fifth(value) : difficulty === 2 ? half(value) : value);

export const characteristic = (d, key) => int(d?.characteristics?.[key], 0, 999, 50);
export const luck = (d) => int(d?.luck, 0, 99, 50);
export const sanity = (d) => int(d?.san?.current, 0, 99, 50);
export const damageBonus = (d) => String(d?.damageBonus ?? '').trim() || '0';
/** The sheet's own line for a skill, if it has one. */
export const trained = (d, name) => listOf(d, 'skills').find((s) => alike(s.name, name)) ?? null;

/** A success marks any skill for the next development phase except these two. */
export const canImprove = (name) => !alike(name, 'Credit Rating') && !alike(name, 'Cthulhu Mythos');

/** What anyone has in a skill without training. null for one the game doesn't know. */
export function startValue(d, name) {
  if (alike(name, 'Dodge')) return half(characteristic(d, 'DEX'));
  const known = catalog.skills.find((s) => alike(s.name, name));
  if (known) return known.base === 'EDU' ? characteristic(d, 'EDU') : int(known.base, 0, 999, 0);
  const group = String(name).match(/^(.+?)\s*\(.+\)\s*$/)?.[1];
  return group && catalog.specialisms[group] ? baseOf(name, d?.characteristics, catalog) : null;
}
/** The value of a skill, trained or not. */
export function skillValue(d, name) {
  const mine = trained(d, name);
  if (mine) return int(mine.value, 0, 999, 0);
  // an untrained Dodge may have been written on the sheet by hand
  return alike(name, 'Dodge') ? int(d?.dodge, 0, 999, startValue(d, name)) : startValue(d, name);
}

/**
 * The skill list as the sheet shows it: what is written there, and every other common skill at
 * its starting value. [{ name, value, base, trained, occupational, improve, listed }]
 */
export function skillRows(d) {
  const mine = listOf(d, 'skills').filter((s) => String(s.name ?? '').trim());
  const common = catalog.skills.filter((s) => !s.uncommon && (!s.era || isModern(d?.era)));
  const names = new Set(mine.map((s) => s.name.trim().toLowerCase()));
  const row = (name, s) => ({
    name, base: startValue(d, name) ?? 0, value: s ? int(s.value, 0, 999, 0) : skillValue(d, name), trained: !!s,
    occupational: !!s?.occupational, improve: !!s?.improve && canImprove(name), listed: common.some((c) => alike(c.name, name)),
  });
  return [...mine.map((s) => row(s.name.trim(), s)), ...common.filter((s) => !names.has(s.name.toLowerCase())).map((s) => row(s.name))]
    .sort((a, b) => compareNames(a.name, b.name));
}

// ---------- weapons ----------

export const UNARMED = { name: 'Unarmed', skillName: 'Fighting (Brawl)', damage: '1D3+DB', range: 'Touch', attacks: '1' };

/** Weapons with a name, and bare hands, which everybody has. */
export function weapons(d) {
  const mine = listOf(d, 'weapons').filter((w) => String(w.name ?? '').trim());
  return mine.some((w) => /^(unarmed|fists?|punch)\b/i.test(w.name)) ? mine : [...mine, UNARMED];
}
/** A weapon's chance to hit: the skill it follows, or the number written beside it. */
export const weaponValue = (d, w) => (w.skillName ? skillValue(d, w.skillName) : null) ?? int(w.skill, 0, 999, 0);
/** A shotgun's damage falls with the distance: "4D6/2D6/1D6". */
export const damages = (w) => String(w.damage ?? '').split('/').map((x) => x.trim()).filter(Boolean);
export const weaponFacts = (w) => [w.range, w.attacks && `${w.attacks} a round`, w.ammo && `holds ${w.ammo}`, w.malf && `malfunctions on ${w.malf}`].filter(Boolean).join(', ');

// ---------- what can be rolled ----------

/** Trait keys as the database's roll_check reads them; a weapon is turned into its skill first. */
export const traitKey = { char: (key) => `char:${key}`, skill: (name) => `skill:${name}`, weapon: (name) => `weapon:${name}`, luck: 'luck', sanity: 'san' };

/** { name, value, trait, label } for a picked key, or null when the sheet no longer has it. */
export function traitInfo(d, key) {
  const [kind, ...rest] = String(key).split(':');
  const name = rest.join(':');
  if (kind === 'luck') return { name: 'Luck', value: luck(d), trait: key };
  if (kind === 'san') return { name: 'Sanity', value: sanity(d), trait: key };
  if (kind === 'char') return { name, value: characteristic(d, name), trait: key };
  if (kind === 'weapon') {
    const w = weapons(d).find((x) => alike(x.name, name));
    if (!w) return null;
    const linked = w.skillName && skillValue(d, w.skillName) != null;
    return { name: w.name, value: weaponValue(d, w), trait: linked ? traitKey.skill(w.skillName) : null, label: w.name };
  }
  const value = skillValue(d, name);
  return value == null ? null : { name: trained(d, name)?.name ?? name, value, trait: key };
}

/**
 * An NPC's quick rolls, one to a line, damage after a comma: "Fighting (Brawl) 45, 1D3+1D4",
 * "Dodge 25", "Spot Hidden: 60%". `unread` lists the lines that are not a name and a number.
 */
export function parseRolls(text) {
  const pools = [], unread = [];
  for (const line of String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^(.*[^\s:=–—-])(?:\s*[:=–—-]\s*|\s+)(\d{1,3})\s*%?(?:\s*[,;(]\s*(?:damage\s*)?([^)]*?)\)?)?$/i.exec(line);
    const value = Number(m?.[2]), damage = (m?.[3] ?? '').trim();
    if (m && value >= 1 && value <= 999 && (!damage || damages({ damage }).every(isFormula))) pools.push({ label: m[1].slice(0, 60), value, ...(damage && { damage }) });
    else unread.push(line);
  }
  return { pools, unread };
}
export const rollLine = (p) => `${p.label} ${p.value}${p.damage ? `, ${p.damage}` : ''}`;

/** Dice the database will take: "1D8+DB", "2D6+4", "1D3+half DB". */
export const isFormula = (text) => /^(?:\d{0,2}D\d{1,3}|\d{1,3}|(?:HALF|½)?DB)(?:[+\-−–](?:\d{0,2}D\d{1,3}|\d{1,3}|(?:HALF|½)?DB))*$/i.test(String(text).replace(/\s/g, ''));

export const OUTCOMES = {
  critical: { text: 'Critical success', tone: 'gold' },
  extreme: { text: 'Extreme success', tone: 'gold' },
  hard: { text: 'Hard success', tone: 'ok' },
  regular: { text: 'Success', tone: 'ok' },
  failure: { text: 'Failure', tone: 'dim' },
  fumble: { text: 'Fumble', tone: 'blood' },
};

/** A line about an investigator, for lists. */
export const facts = (d) => [d?.occupation?.name, d?.era, d?.age && `age ${d.age}`].filter(Boolean).join(', ');
/** What the import dialog says of one: [label, text] pairs. */
export const summary = (d) => [['Occupation', d.occupation?.name || 'none'], ['Era / age', `${d.era || 'none'} / ${int(d.age, 0, 200, 30)}`],
  ['Best skills', skillRows(d).filter((s) => s.trained).sort((a, b) => b.value - a.value).slice(0, 5).map((s) => `${s.name} ${s.value}`).join(', ') || 'none'],
  ['Hit points / Sanity / Luck', `${int(d.hp?.current, 0, 999, 10)} / ${sanity(d)} / ${luck(d)}`]];

/** What an NPC has besides its card (library.js): quick rolls. */
export const npcs = {
  kinds: () => catalog.occupations.map((o) => o.name), hunger: false, titles: 'The curator, the woman at the boarding house…', known: 'What the investigators know',
  rolls: 'Quick rolls', several: 'quick rolls', placeholder: 'One per line: name and number, damage after a comma\nFighting 45, 1D3+1D4\nDodge 25',
  line: rollLine, read: parseRolls, shape: 'Each line needs a name and a number, like "Dodge 25". For a weapon, add its damage after a comma, like "Knife 40, 1D4+2".',
  filled: 'The quick rolls are its weapons and best skills. You can change them before saving.',
};
