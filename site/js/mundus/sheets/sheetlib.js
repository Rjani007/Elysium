// The one piece of MundusMaker's sheetlib.js the copied creators use.
import { el } from '../util.js';

export function surprisePickButton(items, onPick) {
  return el('button', {
    type: 'button', class: 'ghost small', title: 'Pick one of these options at random', disabled: !items.length,
    onclick: () => onPick(items[Math.floor(Math.random() * items.length)]),
  }, '🎲 Surprise me');
}
