# Elysium

Elysium is an online table for Vampire: The Masquerade 5th Edition and Call of Cthulhu 7th
Edition. Everyone connects from a browser. It works together with MundusMaker, a local
worldbuilding wiki that keeps characters in the same format.

## What it does

A storyteller (the Keeper, in Call of Cthulhu) starts a chronicle and sends the players an
invite link. A chronicle plays one game, chosen when it is started, and can have several tables,
each with its own players and rolls.

Players can create a character step by step. The rules are checked along the way, and "Build one
for me" fills in whatever is still open. They can also fill in a blank sheet by hand, or import a
character:

- Both games take MundusMaker character files (⇩ Character file on a sheet).
- Vampire also takes MundusMaker sheet PDFs (Player sheet PDF, in the Familiar layout), Progeny
  save files (Save File) and PDFs (Download PDF), and the official fillable V5 character sheet,
  filled in and saved as a PDF. PDFs are read in the browser and are not uploaded.

Changes to a sheet are saved as they are made and show at the table right away. After the session
a character can be exported to MundusMaker again.

All dice are rolled on the server, which also works out the results. A private roll is shown only
to the player who made it and the storyteller.

- Vampire: click traits on the sheet to build a pool, then add a specialty, Blood Surge, a
  modifier or a Difficulty. Hunger dice, messy criticals and bestial failures are counted.
  There are buttons for Willpower re-rolls, Rouse checks, Remorse, Willpower and frenzy tests.
- Call of Cthulhu: click a skill, a characteristic or a weapon, then add bonus or penalty dice or
  a Hard or Extreme difficulty. A failed roll can be pushed, or bought with Luck. Sanity rolls
  take the loss off the sheet, successes mark skills, and the development phase rolls for them.

The storyteller keeps a library of NPCs and handouts and reveals them to a whole table or to one
player. An NPC's secrets are only ever sent to the storyteller. A table also has a chat with
whispers, private notes, and a YouTube playlist that plays the same track for everyone.

Elysium is a static site (plain JavaScript modules, no build step) on GitHub Pages. Supabase
handles accounts, data, files and live updates. [SETUP.md](SETUP.md) explains how to put your own
copy online.

## Running it on your computer

You need Node 22 or newer and Docker Desktop.

```bash
npm install
```

```bash
npm run db:start
```

```bash
node scripts/seed-local.js
```

```bash
npm run serve
```

Then open http://localhost:4890. The seed script makes a demo chronicle for each game and three
test accounts (storyteller, ana and ben `@example.test`). Their passwords are in
`.local/test-users.json`, which is not committed.

## Tests

```bash
npm test
```

```bash
npm run test:db
```

```bash
npm run test:browser
```

`npm test` covers the importers, the arithmetic of both games, the characters the creators build,
and how edits are saved. The other two need the local database. `npm run test:db` checks the
privacy rules, the dice and the live updates. `npm run test:browser` uses the site in headless
Edge or Chrome, on a desktop and a phone screen.

## License

MIT. supabase-js is included under its own MIT license (`site/vendor/`).

Elysium is an unofficial fan tool. It contains names and numbers, but no rules text.

Vampire: The Masquerade: portions of the materials are the copyrights and trademarks of
Paradox Interactive AB, and are used with permission. All rights reserved. For more
information please visit [worldofdarkness.com](https://www.worldofdarkness.com).

Call of Cthulhu: Elysium uses trademarks and/or copyrights owned by Chaosium Inc/Moon Design
Publications LLC, which are used under Chaosium Inc's
[Fan Material Policy](https://www.chaosium.com/fan-material-policy/). We are expressly
prohibited from charging you to use or access this content. Elysium is not published,
endorsed, or specifically approved by Chaosium Inc. For more information about Chaosium
Inc's products, please visit [www.chaosium.com](https://www.chaosium.com).
