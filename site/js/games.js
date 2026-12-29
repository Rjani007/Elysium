// The games a chronicle can play. chronicles.system names one, and the database checks it.
// This file holds what differs between them: the words each game uses, and the modules for its
// sheet and dice, which load when a page calls loadGame(). "Chronicle" and "table" are the
// site's own words and stay the same in every game.

import { gameLists } from './util.js';

const GAMES = {
  vtm5: {
    key: 'vtm5', name: 'Vampire: The Masquerade', edition: 'fifth edition',
    icon: '🩸', npcIcon: '🦇', // where there is no portrait
    // who runs the game, as a title and mid-sentence (the database calls the role 'storyteller' in every game)
    teller: 'Storyteller', gm: 'storyteller', gms: 'storytellers',
    kind: 'Clan', // what a character is in a word, and what the npcs.clan column is called
    party: 'Coterie', cast: 'Kindred', // tabs at the table
    examples: { chronicle: 'Chicago by Night, The Rack…', about: 'Optional, such as the city and the year', table: 'The Anarch table, Side session…', mood: 'Mood (Elysium, combat, chase…)' },
    listed: ['clan', 'generation', 'predatorType'], // the parts of a sheet facts() reads, for lists
    files: {
      accept: '.json,application/json,.pdf,application/pdf',
      note: 'Imports take MundusMaker character files (⇩ Character file on a V5 sheet) or sheet PDFs (Player sheet PDF), ' +
        'Progeny save files (Save File) or PDFs (Download PDF), and the official fillable V5 character sheet, filled in and saved as a PDF.',
      short: 'A filled-in V5 sheet PDF, a MundusMaker character file or a Progeny save',
      replaces: 'Damage, hunger and XP',
    },
    async load() {
      const [rules, sheet, table] = await Promise.all([import('./v5.js'), import('./v5sheet.js'), import('./v5table.js')]);
      return { blank: rules.blankSheet, facts: rules.facts, summary: rules.summary, npcs: rules.npcs, sheet: sheet.vampireSheet, table: table.vampireTable };
    },
    async creator() {
      const [{ wizard }, data] = await Promise.all([import('./mundus/sheets/vtmcreator.js'), gameLists('vtm5.json')]);
      return { wizard, data };
    },
  },
  coc7: {
    key: 'coc7', name: 'Call of Cthulhu', edition: 'seventh edition',
    icon: '🔎', npcIcon: '🎩',
    teller: 'Keeper', gm: 'Keeper', gms: 'Keepers',
    kind: 'Occupation',
    party: 'Party', cast: 'People',
    examples: { chronicle: 'Boston 1923, The Dobbs Estate…', about: 'Optional, such as the place and the year', table: 'The Tuesday table, Side session…', mood: 'Mood (library, combat, chase…)' },
    listed: ['occupation', 'era', 'age'],
    files: {
      accept: '.json,application/json',
      note: 'Imports take MundusMaker character files: ⇩ Character file on a Call of Cthulhu sheet.',
      short: 'A MundusMaker character file',
      replaces: 'Hit points, Sanity, Luck and skill marks',
    },
    async load() {
      const [rules, sheet, table] = await Promise.all([import('./coc.js'), import('./cocsheet.js'), import('./coctable.js')]);
      await rules.loadCatalog();
      return { blank: rules.blankSheet, facts: rules.facts, summary: rules.summary, npcs: rules.npcs, sheet: sheet.investigatorSheet, table: table.investigatorTable };
    },
    async creator() {
      const [{ wizard }, data] = await Promise.all([import('./mundus/sheets/coccreator.js'), gameLists('coc7.json')]);
      return { wizard, data };
    },
  },
};
export const ALL_GAMES = Object.values(GAMES);

export const gameOf = (system) => GAMES[system] ?? GAMES.vtm5;

/**
 * The game with its modules loaded: blank() makes a new sheet, facts(data) is one line about a
 * character, summary(data) a few [label, text] pairs, npcs describes an NPC's fields, and
 * sheet(kit) and table(ctx) draw. For the creator page, await game.creator(): { wizard, data }.
 */
export async function loadGame(system) {
  const game = gameOf(system);
  game.loading ??= game.load().then((parts) => Object.assign(game, parts), (err) => { game.loading = null; throw err; });
  return game.loading;
}
