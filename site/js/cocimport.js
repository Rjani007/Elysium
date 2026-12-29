// Turns a MundusMaker coc7 sheet into the shape the database accepts (public.coc_sanitize), and
// an investigator into an NPC. Pure functions, like importers.js.

import { int } from './util.js';
import {
  BACKSTORY, CHARS, CONDITIONS, TEXT_KEYS, blankSheet, characteristic, damageBonus, damages, half, isFormula, luck, names, sanity, skillRows, skillValue,
  weaponFacts, weaponValue, weapons,
} from './coc.js';

const text = (v, max = 20000) => (v == null || typeof v === 'object' ? '' : String(v)).slice(0, max).trim();
const rows = (v) => (Array.isArray(v) ? v.slice(0, 200) : []);
const inside = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** { data, warnings }: known fields only, with numbers kept within their limits. */
export function normalizeInvestigator(input) {
  const src = inside(input);
  const d = blankSheet();
  const warnings = [];

  for (const k of TEXT_KEYS) if (text(src[k])) d[k] = text(src[k]);
  d.age = int(src.age, 0, 200, d.age);
  for (const [k, v] of Object.entries(inside(src.characteristics))) {
    const key = k.trim().toUpperCase();
    if (CHARS.includes(key)) d.characteristics[key] = int(v, 0, 999, 50);
    else warnings.push(`Skipped unknown characteristic "${k}".`);
  }
  const [lo, hi] = rows(src.occupation?.creditRange);
  d.occupation = { name: text(src.occupation?.name ?? src.occupation, 120), creditRange: [int(lo, 0, 99, 0), int(hi, 0, 99, 99)] };

  d.luck = int(src.luck, 0, 99, d.luck);
  if (src.luckStart != null) d.luckStart = int(src.luckStart, 0, 99, d.luck);
  for (const which of ['hp', 'mp']) d[which] = { max: int(src[which]?.max, 0, 999, 10), current: int(src[which]?.current ?? src[which]?.max, 0, 999, 10) };
  d.san = { start: int(src.san?.start, 0, 99, 50), current: int(src.san?.current ?? src.san?.start, 0, 99, 50), max: int(src.san?.max, 0, 99, 99) };
  for (const [k] of CONDITIONS) d[k] = src[k] === true;
  if (src.ageEffects === false) d.ageEffects = false;
  d.build = int(src.build, -10, 50, 0);
  d.move = int(src.move, 0, 50, 8);
  d.dodge = int(src.dodge, 0, 999, half(characteristic(d, 'DEX')));

  const seen = new Set();
  for (const s of rows(src.skills)) {
    const name = text(s?.name, 80), key = name.toLowerCase();
    if (!name) continue;
    if (seen.has(key)) { warnings.push(`"${name}" was on the sheet twice; the first one counts.`); continue; }
    seen.add(key);
    d.skills.push({ name, value: int(s.value, 0, 999, 0), occupational: !!s.occupational, improve: !!s.improve });
  }
  d.weapons = rows(src.weapons).map((w) => ({
    name: text(w?.name, 80), skill: int(w?.skill, 0, 999, 0), ...(text(w?.skillName, 80) && { skillName: text(w.skillName, 80) }),
    damage: text(w?.damage, 60), range: text(w?.range, 60), attacks: text(w?.attacks, 60), ammo: text(w?.ammo, 60), malf: text(w?.malf, 60),
  })).filter((w) => w.name);
  d.gear = names(rows(src.gear)).map((name) => ({ name: name.slice(0, 400) }));
  d.fellows = names(rows(src.fellows)).map((name) => name.slice(0, 400));
  for (const [key] of BACKSTORY) d.backstory[key] = text(src.backstory?.[key]);
  d.development = { log: Array.isArray(src.development?.log) ? src.development.log.slice(-30) : [] };
  return { data: d, warnings };
}

/** "1D8+DB" for somebody without a sheet to read the bonus from: "1D8+1D4", "1D3", "1D8-1". */
export function withBonus(damage, bonus) {
  const tidy = String(bonus ?? '').replace(/\s/g, '').replace(/[−–]/g, '-').toUpperCase();
  const m = /^([+-]?)(?:(\d{0,2})D(\d{1,3})|(\d{1,3}))$/.exec(tidy);
  // half of 1D4 is what 1D2 rolls; half of a flat number loses the odd point
  const term = (halved) => {
    if (!m) return '';
    const by = m[3] ? `${m[2] || 1}D${halved ? half(Number(m[3])) : m[3]}` : String(halved ? half(Number(m[4])) : Number(m[4]));
    return by === '0' ? '' : `${m[1] || '+'}${by}`;
  };
  return String(damage ?? '').replace(/\s*\+\s*(half|½)?\s*DB/gi, (all, halved) => term(!!halved)).trim();
}

/** What the NPC editor holds: the card, quick rolls for its weapons and best skills, the rest in the notes. */
export function npcFromInvestigator(name, d) {
  const bonus = damageBonus(d);
  const trained = skillRows(d).filter((s) => s.trained).sort((a, b) => b.value - a.value);
  const armed = weapons(d).slice(0, 8).map((w) => {
    const damage = withBonus(w.damage, bonus);
    return { label: w.name, value: weaponValue(d, w), ...(damage && damages({ damage }).every(isFormula) && { damage }) };
  });
  const inFights = new Set(['dodge', ...weapons(d).map((w) => String(w.skillName ?? '').toLowerCase())]);
  const rest = trained.filter((s) => !inFights.has(s.name.toLowerCase()) && !/^(credit rating|cthulhu mythos)$/i.test(s.name) && s.value > 0).slice(0, 12);
  const pools = [...armed, { label: 'Dodge', value: skillValue(d, 'Dodge') }, ...rest.map((s) => ({ label: s.name, value: s.value }))].filter((p) => p.value > 0);
  const notes = [
    CHARS.map((k) => `${k} ${characteristic(d, k)}`).join(', '),
    `Hit points ${int(d.hp?.current, 0, 999, 10)} of ${int(d.hp?.max, 0, 999, 10)}, Magic points ${int(d.mp?.current, 0, 999, 10)}, Sanity ${sanity(d)}, Luck ${luck(d)}`,
    `Damage bonus ${bonus}, Build ${int(d.build, -10, 50, 0)}, Move ${int(d.move, 0, 50, 8)}`,
    `Skills: ${trained.map((s) => `${s.name} ${s.value}`).join(', ') || 'none'}`,
    d.weapons?.length ? `Weapons: ${weapons(d).map((w) => `${w.name} (${[w.damage, weaponFacts(w)].filter(Boolean).join(', ')})`).join('; ')}` : '',
    d.gear?.length ? `Gear: ${names(d.gear).join(', ')}` : '',
    [d.cash && `Cash: ${d.cash}`, d.spendingLevel && `Spending level: ${d.spendingLevel}`, d.assets && `Assets: ${d.assets}`].filter(Boolean).join('. '),
    ...BACKSTORY.filter(([key]) => key !== 'description' && d.backstory?.[key]).map(([key, label]) => `${label}: ${d.backstory[key]}`),
    d.notes || '',
  ].filter(Boolean).join('\n');
  return { name, title: '', clan: String(d.occupation?.name ?? '').slice(0, 60), description: d.backstory?.description || '', hunger: 0, pools, notes };
}
