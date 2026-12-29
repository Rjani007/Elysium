// Small controls for the dice trays (v5table.js, coctable.js). Each is made once and then
// updated in place, so a roll, a message or a change to the sheet doesn't interrupt typing.
import { el } from './util.js';

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
export const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };
export const fill = (input, v) => { if (input !== document.activeElement && input.value !== String(v)) input.value = v; };

/** Controls that call draw() after every change to them. */
export function trayControls(draw) {
  return {
    numberBox(label, min, max, attrs, onInput) {
      const n = el('input', { type: 'number', min, max, class: 'num', 'aria-label': label, ...attrs });
      n.addEventListener('input', () => { onInput(n.value); draw(); });
      n.addEventListener('blur', () => draw()); // shows the number that will be rolled, now that typing is over
      return n;
    },
    checkBox(title, onChange) {
      const box = el('input', { type: 'checkbox', onchange: () => { onChange(box.checked); draw(); } });
      const text = el('span');
      return { node: el('label', { class: 'check small', title }, box, text), show(on, label) { box.checked = on; say(text, label); } };
    },
    diceStepper(onStep) {
      const text = el('span', { class: 'small' });
      const step = (by) => () => { onStep(by); draw(); };
      return {
        node: el('span', { class: 'stepper', 'aria-label': 'Bonus or penalty dice' },
          el('button', { class: 'icon-btn small', 'aria-label': 'One die fewer', onclick: step(-1) }, '−'), text,
          el('button', { class: 'icon-btn small', 'aria-label': 'One die more', onclick: step(1) }, '+')),
        show: (now) => say(text, now),
      };
    },
    /** "What for?", kept in t.label; Enter rolls. */
    labelBox(get, set, roll) {
      const input = el('input', {
        placeholder: 'What for? (optional)', maxlength: 120, class: 'grow', 'aria-label': 'What the roll is for',
        oninput: () => set(input.value),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); roll(); } },
      });
      return { node: input, show() { if (input.value !== get()) input.value = get(); } };
    },
  };
}
