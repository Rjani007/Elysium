// What the files copied from MundusMaker (scripts/mundus.js) expect of its util.js.
import { toast as say } from '../util.js';

export { el } from '../util.js';
export const toast = (message, ms) => say(message, { ms });
export const uid = () => Math.random().toString(36).slice(2, 8);

/** A small repeatable random number generator (mulberry32), seeded with any text or number. */
export function makeRng(seed) {
  let a = 2166136261;
  if (typeof seed === 'number') a = seed;
  else for (const c of String(seed)) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  const rng = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (min, max) => min + rng() * (max - min);
  rng.int = (min, max) => Math.floor(rng.range(min, max + 1));
  rng.pick = (list) => list[Math.floor(rng() * list.length)];
  rng.chance = (p) => rng() < p;
  return rng;
}
