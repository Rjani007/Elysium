// Copies the character creators from MundusMaker (../mundusmaker, same author and MIT licence),
// with the rules and name lists they use. They are changed there, never here:
//
//   node scripts/mundus.js [folder]      brings site/js/mundus and site/data up to date
//   node scripts/mundus.js --check       only lists what differs (tests/unit/creator.test.js does the same check)
//
// Three files in site/js/mundus are ours, small replacements for MundusMaker's: util.js,
// sheets/familiar.js and sheets/sheetlib.js. EDITS changes the few lines that mention
// MundusMaker's own screens. If one no longer matches, nothing is copied.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const MUNDUS = join(root, '..', 'mundusmaker');

const DONE = ['Everything checks out. Create the character to add the sheet to your world; it stays editable there.',
  'Everything checks out. Create the character to add them to this chronicle. You can still edit the sheet afterwards.'];
const PREVIEW = ['preview.innerHTML = familiarHtml(', 'preview.append(sheetPreview('];
const EDITS = {
  'sheets/coccreator.js': [DONE, ["import { familiarHtml } from './familiar.js';", "import { sheetPreview } from './familiar.js';"],
    [`${PREVIEW[0]}'coc7', withSkillBases(R.buildInvestigator(d, data), data), { name: d.name || '' });`, `${PREVIEW[1]}'coc7', R.buildInvestigator(d, data)));`],
    ["import { withSkillBases } from './cocskills.js';\n", '']],
  'sheets/vtmcreator.js': [DONE, ["import { familiarHtml } from './familiar.js';", "import { sheetPreview } from './familiar.js';"],
    [`${PREVIEW[0]}'vtm5', sheet, { name: d.name || '' });`, `${PREVIEW[1]}'vtm5', sheet));`],
    ["Spend it from the sheet editor's Spend XP panel, which checks the costs and records each purchase.", 'Spend it on the finished sheet: raise the dots, then write the cost under Experience.'],
    ["`MundusMaker doesn't include the bane's text. Copy it", "`Elysium doesn't include the bane's text. Copy it"]],
  'sheets/vtmrules.js': [[' XP to spend (Spend XP in the sheet editor).', ' XP to spend.']],
};
const FILES = ['names.js', ...['cocrules', 'cocideas', 'coccreator', 'creatorui', 'vtmrules', 'vtmideas', 'vtmauto', 'vtmcreator'].map((n) => `sheets/${n}.js`)];
const DATA = ['coc7.json', 'vtm5.json'];
const NOTE = '// Copied from MundusMaker by scripts/mundus.js. Change it there, not here.\n';

/** { path in this repository: what it should hold } */
export async function copies(from = MUNDUS) {
  const read = (path) => readFileSync(join(from, 'public', path), 'utf8').replaceAll('\r\n', '\n');
  const out = {};
  for (const name of FILES) {
    let text = read(`js/${name}`);
    for (const [was, now] of EDITS[name] ?? []) {
      if (text.split(was).length !== 2) throw new Error(`${name}: expected once, found ${text.split(was).length - 1} times: ${was.slice(0, 80)}`);
      text = text.replace(was, () => now);
    }
    out[`site/js/mundus/${name}`] = NOTE + text;
  }
  // the creators only need the modern jobs from this file
  // (as a data: address, because Node would take a .js file over there for CommonJS)
  const { JOBS, v5Traits } = await import(`data:text/javascript;base64,${Buffer.from(read('js/ideatables.js')).toString('base64')}`);
  out['site/js/mundus/ideatables.js'] = `${NOTE}/** [job, Call of Cthulhu occupation, weapons, [mortal template, attributes that matter, skills that matter]] */
export const JOBS = { modern: ${JSON.stringify(JOBS.modern).replaceAll('],["', '],\n  ["')} };
export const v5Traits = ${v5Traits};
`;
  for (const name of DATA) out[`site/data/${name}`] = read(`systems/${name}`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), check = args.includes('--check');
  const wanted = await copies(args.find((a) => !a.startsWith('--')));
  const differs = Object.keys(wanted).filter((p) => !existsSync(join(root, p)) || readFileSync(join(root, p), 'utf8').replaceAll('\r\n', '\n') !== wanted[p]);
  if (!check) for (const p of differs) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), wanted[p]); }
  console.log(differs.length ? `${check ? 'Differs' : 'Copied'}:\n  ${differs.join('\n  ')}` : 'Everything is up to date.');
  if (check && differs.length) process.exitCode = 1;
}
