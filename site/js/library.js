// NPC and handout editors (storytellers) and the viewers players see once something is revealed.
import { sb, q } from './supa.js';
import { el, fail, toast, modal, confirmDialog, richText } from './util.js';
import { mediaImg, mediaUrl, prepareImage, preparePdf, uploadMedia, removeMedia, dataUrlToFile, ACCEPT_IMAGES, ACCEPT_HANDOUTS } from './media.js';
import { CLANS, parsePools } from './v5.js';
import { importCharacterFile, npcFromCharacter } from './importers.js';

/**
 * A new item is made first and gets its file after, so saving can fail halfway. undo() takes the
 * half-made item back: straight away or, if the connection was down, before the next try.
 */
function newItem(table) {
  let id = null;
  return {
    async make(values) {
      const [row] = await q(sb.from(table).insert(values).select());
      id = row.id;
      return row;
    },
    async undo() {
      if (id) await q(sb.from(table).delete().eq('id', id));
      id = null;
    },
  };
}

// ---------- NPCs ----------

export function npcCard(npc, extra = null) {
  return el('article', { class: 'npc-card' },
    el('div', { class: 'portrait' }, npc.portrait_path ? mediaImg(npc.portrait_path, { alt: '' }) : el('span', {}, '🦇')),
    el('div', { class: 'npc-text' },
      el('h3', {}, npc.name),
      npc.title || npc.clan ? el('p', { class: 'muted small' }, [npc.title, npc.clan].filter(Boolean).join(' · ')) : null,
      npc.description ? richText(npc.description) : null,
      extra));
}

/** Create or edit an NPC: its public card, and the secrets only storytellers ever read. */
export async function editNpc(chronicle, npc = null, onSaved = null) {
  const secrets = npc ? (await q(sb.from('npc_secrets').select('*').eq('npc_id', npc.id)))[0] : null;
  const f = {
    name: el('input', { value: npc?.name || '', maxlength: 80, required: true }),
    title: el('input', { value: npc?.title || '', maxlength: 120, placeholder: 'Prince of the city, the bartender at Lucky\'s…' }),
    clan: el('input', { value: npc?.clan || '', maxlength: 60, list: 'clan-list', placeholder: 'As far as the players know' }),
    description: el('textarea', { rows: 4, maxlength: 8000, placeholder: 'What the coterie knows. Players see this once you reveal the NPC.' }, npc?.description || ''),
    notes: el('textarea', { rows: 4, maxlength: 20000, placeholder: 'Only storytellers ever see this.' }, secrets?.notes || ''),
    hunger: el('input', { type: 'number', min: 0, max: 5, value: secrets?.hunger ?? 1 }),
    pools: el('textarea', { rows: 3, placeholder: 'One per line: Label: dice\nPhysical: 6\nDominate: 7' },
      (secrets?.pools || []).map((p) => `${p.label}: ${p.dice}`).join('\n')),
    portrait: el('input', { type: 'file', accept: ACCEPT_IMAGES }),
  };
  // A new NPC can start from a character sheet: a filled-in V5 sheet PDF, a MundusMaker
  // character file or a Progeny save. Nothing is saved until "Add NPC".
  let sheetPortrait = null;
  const sheetFile = el('input', { type: 'file', accept: '.json,application/json,.pdf,application/pdf', hidden: true });
  const sheetNote = el('div', {});
  sheetFile.addEventListener('change', async () => {
    const file = sheetFile.files[0];
    sheetFile.value = '';
    if (!file) return;
    try {
      const { name, data, warnings, portrait } = await importCharacterFile(new Uint8Array(await file.arrayBuffer()));
      const n = npcFromCharacter(name, data);
      f.name.value = n.name;
      f.title.value = n.title;
      f.clan.value = n.clan;
      f.description.value = n.description;
      f.notes.value = n.notes;
      f.hunger.value = n.hunger;
      f.pools.value = n.pools.map((p) => `${p.label}: ${p.dice}`).join('\n');
      sheetPortrait = portrait ? dataUrlToFile(portrait) : null;
      sheetNote.replaceChildren(el('p', { class: 'muted small' }, `Filled in from ${file.name}. Each quick pool pairs a Skill with a usual Attribute; change any before saving.`),
        warnings.length ? el('details', {}, el('summary', { class: 'small' }, `${warnings.length} thing${warnings.length > 1 ? 's' : ''} to check`),
          el('ul', {}, warnings.map((w) => el('li', { class: 'small' }, w)))) : '');
    } catch (err) { fail(err); }
  });
  const poolNote = el('small', { class: 'form-note', role: 'alert', hidden: true });
  const readPools = () => {
    const { pools, unread } = parsePools(f.pools.value);
    poolNote.textContent = unread.length ? `Not understood: ${unread.map((l) => `“${l}”`).join(', ')}. Each line needs a name and 1 to 30 dice, like “Physical: 8”.`
      : pools.length > 30 ? `That makes ${pools.length} pools; 30 is the most an NPC can have.` : '';
    poolNote.hidden = !poolNote.textContent;
    return poolNote.hidden ? pools : null;
  };
  f.pools.addEventListener('input', () => { if (!poolNote.hidden) readPools(); });
  const save = el('button', { class: 'btn btn-primary', type: 'submit' }, npc ? 'Save' : 'Add NPC');
  const fresh = newItem('npcs');
  const form = el('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      const pools = readPools();
      if (!pools) return f.pools.focus();
      save.disabled = true;
      let path = null;
      try {
        const card = { name: f.name.value.trim(), title: f.title.value.trim(), clan: f.clan.value.trim(), description: f.description.value };
        const file = f.portrait.files[0] || sheetPortrait;
        const img = file ? await prepareImage(file, 900) : null;
        await fresh.undo();
        const { id } = npc || await fresh.make({ chronicle_id: chronicle, ...card });
        if (img) path = await uploadMedia({ chronicle, kind: 'npcs', id, ...img });
        await q(sb.from('npc_secrets').update({ notes: f.notes.value, hunger: Math.max(0, Math.min(5, Number(f.hunger.value) || 0)), pools }).eq('npc_id', id));
        if (npc || path) await q(sb.from('npcs').update({ ...card, ...(path && { portrait_path: path }) }).eq('id', id));
        if (path && npc?.portrait_path) removeMedia(npc.portrait_path).catch(() => {});
        toast(npc ? 'NPC saved.' : 'NPC added. Players can\'t see it until you reveal it.');
        close();
        onSaved?.();
      } catch (err) {
        fail(err);
        await removeMedia(path).catch(() => {});
        await fresh.undo().catch(() => {});
        save.disabled = false;
      }
    },
  },
  npc ? null : el('div', { class: 'stack-tight' },
    el('div', { class: 'row wrap' },
      el('button', { class: 'btn btn-small', type: 'button', onclick: () => sheetFile.click() }, '⇪ Fill in from a character sheet…'),
      el('span', { class: 'muted small' }, 'A filled-in V5 sheet PDF, a MundusMaker character file or a Progeny save'), sheetFile),
    sheetNote),
  el('fieldset', {}, el('legend', {}, 'What players see once revealed'),
    el('label', { class: 'field' }, el('span', {}, 'Name'), f.name),
    el('div', { class: 'two-col' },
      el('label', { class: 'field' }, el('span', {}, 'Title or role'), f.title),
      el('label', { class: 'field' }, el('span', {}, 'Clan'), f.clan)),
    el('label', { class: 'field' }, el('span', {}, 'Description'), f.description),
    el('label', { class: 'field' }, el('span', {}, 'Portrait'), f.portrait)),
  el('fieldset', { class: 'secret' }, el('legend', {}, '🔒 Storyteller only'),
    el('label', { class: 'field' }, el('span', {}, 'Notes'), f.notes),
    el('div', { class: 'two-col' },
      el('label', { class: 'field' }, el('span', {}, 'Hunger'), f.hunger),
      el('label', { class: 'field' }, el('span', {}, 'Quick dice pools'), f.pools, poolNote))),
  el('datalist', { id: 'clan-list' }, CLANS.map((c) => el('option', { value: c }))));
  const { close, dismiss } = modal(npc ? `Edit ${npc.name}` : 'New NPC', form, {
    wide: true,
    guard: true,
    actions: [
      npc ? el('button', {
        class: 'btn btn-danger', type: 'button', style: 'margin-right:auto',
        onclick: async () => {
          if (!await confirmDialog(`Delete ${npc.name}? This can't be undone.`, { ok: 'Delete', danger: true })) return;
          try {
            await q(sb.from('npcs').delete().eq('id', npc.id));
            if (npc.portrait_path) removeMedia(npc.portrait_path).catch(() => {});
            close();
            onSaved?.();
          } catch (err) { fail(err); }
        },
      }, 'Delete') : null,
      el('button', { class: 'btn', type: 'button', onclick: () => dismiss() }, 'Cancel'),
      save,
    ],
  });
  save.addEventListener('click', (e) => { e.preventDefault(); form.requestSubmit(); });
  f.name.focus();
}

// ---------- Handouts ----------

export const HANDOUT_ICON = { text: '📜', image: '🖼', pdf: '📄' };

export async function editHandout(chronicle, handout = null, onSaved = null) {
  const kind = el('select', { disabled: !!handout },
    el('option', { value: 'text' }, 'Written note'),
    el('option', { value: 'image' }, 'Picture'),
    el('option', { value: 'pdf' }, 'PDF'));
  kind.value = handout?.kind || 'text';
  const title = el('input', { value: handout?.title || '', maxlength: 120, required: true, placeholder: 'A letter sealed in black wax' });
  const body = el('textarea', { rows: 8, maxlength: 20000, placeholder: 'The text players will read. **bold** and *italic* work.' }, handout?.body || '');
  const file = el('input', { type: 'file', accept: ACCEPT_HANDOUTS });
  const bodyField = el('label', { class: 'field' }, el('span', {}, 'Text'), body);
  const fileField = el('label', { class: 'field' }, el('span', {}, handout?.file_path ? 'Replace the file' : 'File'), file,
    el('small', { class: 'muted' }, 'Pictures are shrunk before upload to keep things quick. 10 MB at most.'));
  const sync = () => {
    bodyField.querySelector('span').textContent = kind.value === 'text' ? 'Text' : 'Caption (optional)';
    fileField.hidden = kind.value === 'text';
  };
  kind.addEventListener('change', sync);
  sync();
  const save = el('button', { class: 'btn btn-primary', type: 'submit' }, handout ? 'Save' : 'Add handout');
  const fresh = newItem('handouts');
  const form = el('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      const chosen = kind.value === 'text' ? null : file.files[0]; // one picked before switching to a written note stays out
      if (!handout && kind.value !== 'text' && !chosen) return fail(new Error('Choose a file to upload.'));
      save.disabled = true;
      let path = null;
      try {
        const upload = !chosen ? null : kind.value === 'pdf' ? preparePdf(chosen) : await prepareImage(chosen, 2000);
        const words = { title: title.value.trim(), body: body.value };
        await fresh.undo();
        const { id } = handout || await fresh.make({ chronicle_id: chronicle, kind: kind.value, ...words });
        if (upload) path = await uploadMedia({ chronicle, kind: 'handouts', id, ...upload });
        if (handout || path) await q(sb.from('handouts').update({ ...words, ...(path && { file_path: path }) }).eq('id', id));
        if (path && handout?.file_path) removeMedia(handout.file_path).catch(() => {});
        toast(handout ? 'Handout saved.' : 'Handout added. Players can\'t see it until you reveal it.');
        close();
        onSaved?.();
      } catch (err) {
        fail(err);
        await removeMedia(path).catch(() => {});
        await fresh.undo().catch(() => {});
        save.disabled = false;
      }
    },
  },
  el('div', { class: 'two-col' },
    el('label', { class: 'field' }, el('span', {}, 'Kind'), kind),
    el('label', { class: 'field' }, el('span', {}, 'Title'), title)),
  fileField, bodyField);
  const { close, dismiss } = modal(handout ? `Edit ${handout.title}` : 'New handout', form, {
    wide: true,
    guard: true,
    actions: [
      handout ? el('button', {
        class: 'btn btn-danger', type: 'button', style: 'margin-right:auto',
        onclick: async () => {
          if (!await confirmDialog(`Delete "${handout.title}"? Players who had it lose it too.`, { ok: 'Delete', danger: true })) return;
          try {
            await q(sb.from('handouts').delete().eq('id', handout.id));
            if (handout.file_path) removeMedia(handout.file_path).catch(() => {});
            close();
            onSaved?.();
          } catch (err) { fail(err); }
        },
      }, 'Delete') : null,
      el('button', { class: 'btn', type: 'button', onclick: () => dismiss() }, 'Cancel'),
      save,
    ],
  });
  save.addEventListener('click', (e) => { e.preventDefault(); form.requestSubmit(); });
  title.focus();
}

/** Opens a handout full-size. */
export async function openHandout(h) {
  const body = el('div', { class: 'handout-view' });
  if (h.kind === 'text') body.append(el('div', { class: 'paper' }, richText(h.body)));
  else {
    const url = await mediaUrl(h.file_path);
    if (!url) body.append(el('p', { class: 'muted' }, 'The file is not available.'));
    else if (h.kind === 'image') body.append(el('img', { src: url, alt: h.title }));
    else body.append(el('iframe', { src: url, title: h.title }), el('p', {}, el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open the PDF in a new tab ↗')));
    if (h.body) body.append(richText(h.body));
  }
  modal(`${HANDOUT_ICON[h.kind]} ${h.title}`, body, { wide: true });
}
