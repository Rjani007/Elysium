-- Call of Cthulhu 7e, beside Vampire.
--
-- A chronicle plays one game. It is chosen when the chronicle is created and can't be changed.
-- Seats, NPCs, handouts, music, chat and whispers work the same in both games.
--
--   * chronicles.system is the game. A character's system has to match its chronicle's.
--   * The coc_* functions check an investigator's sheet the way the v5_* functions check a
--     vampire's: field names, clamped numbers and arithmetic. There is no rules text in them.
--   * Percentile rolls are rows in public.rolls like every other roll. Their tens dice, Luck
--     spent, Sanity lost and skills improved are in rolls.detail.

-- ---------------------------------------------------------------------------
-- One game per chronicle
-- ---------------------------------------------------------------------------

alter table public.chronicles
  add column system text not null default 'vtm5'
    constraint chronicles_system_check check (system in ('vtm5', 'coc7')),
  add constraint chronicles_id_system_key unique (id, system);

alter table public.characters drop constraint characters_system_check;
alter table public.characters
  add constraint characters_system_fkey foreign key (chronicle_id, system)
    references public.chronicles (id, system) on delete cascade;

-- 'creator' is Elysium's own character creator
alter table public.characters drop constraint characters_source_check;
alter table public.characters add constraint characters_source_check
  check (source in ('manual', 'mundusmaker', 'progeny', 'pdf', 'creator'));

alter table public.rolls drop constraint rolls_kind_check;
alter table public.rolls add constraint rolls_kind_check
  check (kind in ('pool', 'rouse', 'remorse', 'reroll', 'tracker',
                  'check', 'push', 'sanity', 'dice', 'improve'));
alter table public.rolls add column detail jsonb;

-- ---------------------------------------------------------------------------
-- The investigator's sheet: field names, validation, skills
-- ---------------------------------------------------------------------------

create function public.coc_characteristics() returns text[]
language sql immutable set search_path = '' as $$
  select array['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'];
$$;

create function public.coc_backstory() returns text[]
language sql immutable set search_path = '' as $$
  select array['description', 'ideology', 'significantPeople', 'meaningfulLocations', 'treasuredPossessions',
               'traits', 'injuries', 'phobias', 'tomes', 'encounters', 'story'];
$$;

-- Validates one value at a sheet path and returns it normalized; raises on anything else.
-- The keys are those of MundusMaker's coc7 sheet, so files move both ways unchanged.
create function public.coc_value(p_path text[], v jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  top text := p_path[1];
  sub text := p_path[2];
  depth int := coalesce(array_length(p_path, 1), 0);
begin
  if (depth = 1 and top in ('era', 'player', 'sex', 'residence', 'birthplace', 'ownLanguage', 'damageBonus',
                            'cash', 'spendingLevel', 'assets', 'keyConnection', 'notes'))
     or (depth = 2 and ((top = 'occupation' and sub = 'name')
                        or (top = 'backstory' and sub = any (public.coc_backstory())))) then
    if jsonb_typeof(v) = 'number' then return to_jsonb(v #>> '{}'); end if;
    if jsonb_typeof(v) is distinct from 'string' or char_length(v #>> '{}') > 20000 then
      raise exception 'sheet field % must be text', array_to_string(p_path, '.') using errcode = '22023';
    end if;
    return v;
  elsif (depth = 1 and top in ('skills', 'weapons', 'gear', 'fellows'))
     or (depth = 2 and ((top = 'development' and sub = 'log') or (top = 'occupation' and sub = 'creditRange'))) then
    if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v) > 200 then
      raise exception 'sheet field % must be a list', array_to_string(p_path, '.') using errcode = '22023';
    end if;
    return v;
  elsif depth = 1 then
    if top = 'age' then return to_jsonb(public.jint(v, 0, 200, 30));
    elsif top in ('luck', 'luckStart') then return to_jsonb(public.jint(v, 0, 99, 50));
    elsif top = 'build' then return to_jsonb(public.jint(v, -10, 50, 0));
    elsif top = 'move' then return to_jsonb(public.jint(v, 0, 50, 8));
    elsif top = 'dodge' then return to_jsonb(public.jint(v, 0, 999, 25));
    elsif top in ('majorWound', 'unconscious', 'dying', 'tempInsane', 'indefInsane', 'ageEffects') then
      if jsonb_typeof(v) is distinct from 'boolean' then
        raise exception 'sheet field % must be true or false', top using errcode = '22023';
      end if;
      return v;
    elsif top in ('characteristics', 'occupation', 'hp', 'mp', 'san', 'backstory', 'development') then
      if jsonb_typeof(v) is distinct from 'object' then
        raise exception 'sheet field % must be an object', top using errcode = '22023';
      end if;
      return public.coc_object(top, v);
    end if;
  elsif depth = 2 then
    if top = 'characteristics' and sub = any (public.coc_characteristics()) then
      return to_jsonb(public.jint(v, 0, 999, 50));
    elsif top in ('hp', 'mp') and sub in ('max', 'current') then
      return to_jsonb(public.jint(v, 0, 999, 10));
    elsif top = 'san' and sub in ('start', 'current', 'max') then
      return to_jsonb(public.jint(v, 0, 99, 50));
    end if;
  end if;
  raise exception 'unknown sheet field %', array_to_string(p_path, '.') using errcode = '22023';
end $$;

-- Normalizes one of the object-valued fields, dropping keys it doesn't know.
create function public.coc_object(top text, v jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  x jsonb;
  out jsonb := '{}'::jsonb;
begin
  for k, x in select * from jsonb_each(v) loop
    begin
      out := out || jsonb_build_object(k, public.coc_value(array[top, k], x));
    exception when sqlstate '22023' then
      null;
    end;
  end loop;
  return out;
end $$;

-- Normalizes a whole sheet (imports, replacements): known keys only, values clamped.
create function public.coc_sanitize(d jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  x jsonb;
  out jsonb := '{}'::jsonb;
begin
  if d is null or jsonb_typeof(d) <> 'object' then
    raise exception 'the sheet must be a JSON object' using errcode = '22023';
  end if;
  for k, x in select * from jsonb_each(d) loop
    begin
      out := out || jsonb_build_object(k, public.coc_value(array[k], x));
    exception when sqlstate '22023' then
      null;
    end;
  end loop;
  return public.coc_sync(out);
end $$;

-- A weapon that follows a skill, and Dodge, take the skill's present value.
create function public.coc_sync(d jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  skills jsonb := case when jsonb_typeof(d -> 'skills') = 'array' then d -> 'skills' else '[]'::jsonb end;
  dodge jsonb;
begin
  if jsonb_typeof(d -> 'weapons') = 'array' and jsonb_array_length(d -> 'weapons') > 0 then
    d := jsonb_set(d, '{weapons}', (
      select jsonb_agg(case when s.value is null then x.w
                            else x.w || jsonb_build_object('skill', public.jint(s.value, 0, 999, 0)) end
                       order by x.place)
        from jsonb_array_elements(d -> 'weapons') with ordinality x (w, place)
        left join lateral (
          select e -> 'value' as value from jsonb_array_elements(skills) e
           where lower(btrim(e ->> 'name')) = lower(btrim(x.w ->> 'skillName')) limit 1) s on true));
  end if;
  select e -> 'value' into dodge from jsonb_array_elements(skills) e
   where lower(btrim(e ->> 'name')) = 'dodge' limit 1;
  if dodge is not null then
    d := jsonb_set(d, '{dodge}', to_jsonb(public.jint(dodge, 0, 999, 0)), true);
  end if;
  return d;
end $$;

-- What an investigator has in a skill they never trained: the game's own base values, the
-- same as site/data/coc7.json (a test compares them). Null for a skill the game doesn't list.
create function public.coc_skill_base(p_name text, d jsonb) returns int
language plpgsql immutable set search_path = '' as $$
declare
  wanted text := lower(regexp_replace(btrim(coalesce(p_name, '')), '\s*\(\s*', ' ('));
  base int;
begin
  if wanted = 'dodge' then return public.jint(d -> 'characteristics' -> 'DEX', 0, 999, 50) / 2; end if;
  if wanted = 'language (own)' then return public.jint(d -> 'characteristics' -> 'EDU', 0, 999, 50); end if;
  select b into base from (values
    ('accounting', 5), ('animal handling', 5), ('anthropology', 1), ('appraise', 5), ('archaeology', 1),
    ('artillery', 1), ('charm', 15), ('climb', 20), ('computer use', 5), ('credit rating', 0),
    ('cthulhu mythos', 0), ('demolitions', 1), ('disguise', 5), ('diving', 1), ('drive auto', 20),
    ('electrical repair', 10), ('electronics', 1), ('fast talk', 5), ('first aid', 30), ('history', 5),
    ('hypnosis', 1), ('intimidate', 15), ('jump', 20), ('law', 5), ('library use', 20), ('listen', 20),
    ('locksmith', 1), ('mechanical repair', 10), ('medicine', 1), ('natural world', 10), ('navigate', 10),
    ('occult', 5), ('operate heavy machinery', 1), ('persuade', 10), ('psychoanalysis', 1), ('psychology', 10),
    ('read lips', 1), ('ride', 5), ('sleight of hand', 10), ('spot hidden', 25), ('stealth', 20), ('swim', 20),
    ('throw', 20), ('track', 10),
    -- specialisms with a base of their own
    ('fighting (axe)', 15), ('fighting (brawl)', 25), ('fighting (garrote)', 15), ('fighting (spear)', 20),
    ('fighting (sword)', 20), ('fighting (whip)', 5), ('firearms (bow)', 15), ('firearms (handgun)', 20),
    ('firearms (rifle/shotgun)', 25), ('firearms (submachine gun)', 15), ('science (mathematics)', 10)
  ) as known (k, b) where k = wanted;
  if base is not null then return base; end if;
  -- any other specialism has its group's base: "Science (Astronomy)", "Art/Craft (Jazz)"
  select b into base from (values
    ('art/craft', 5), ('fighting', 10), ('firearms', 10), ('language', 1), ('pilot', 1), ('science', 1),
    ('survival', 10)
  ) as groups (k, b) where k = split_part(wanted, ' (', 1);
  return base;
end $$;

-- One trait of a sheet: 'char:<KEY>', 'skill:<Name>' or 'luck' -> {name, value, skill?}.
create function public.coc_trait(d jsonb, t text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  kind text := split_part(t, ':', 1);
  wanted text := btrim(substr(t, char_length(kind) + 2));
  saved jsonb;
  base int;
begin
  if t = 'luck' then
    return jsonb_build_object('name', 'Luck', 'value', public.jint(d -> 'luck', 0, 99, 50));
  elsif kind = 'char' then
    wanted := upper(wanted);
    if wanted <> all (public.coc_characteristics()) then
      raise exception 'unknown characteristic %', wanted using errcode = '22023';
    end if;
    return jsonb_build_object('name', wanted, 'value', public.jint(d -> 'characteristics' -> wanted, 0, 999, 50));
  elsif kind = 'skill' then
    select e into saved from jsonb_array_elements(case when jsonb_typeof(d -> 'skills') = 'array'
                                                       then d -> 'skills' else '[]'::jsonb end) e
     where lower(btrim(e ->> 'name')) = lower(wanted) limit 1;
    if saved is not null then
      return jsonb_build_object('name', btrim(saved ->> 'name'), 'skill', btrim(saved ->> 'name'),
                                'value', public.jint(saved -> 'value', 0, 999, 0));
    end if;
    base := public.coc_skill_base(wanted, d);
    if base is null then
      raise exception 'this sheet has no skill called %', left(wanted, 80) using errcode = '22023';
    end if;
    -- an untrained Dodge may have been written on the sheet by hand
    if lower(wanted) = 'dodge' then base := public.jint(d -> 'dodge', 0, 999, base); end if;
    return jsonb_build_object('name', left(wanted, 80), 'skill', left(wanted, 80), 'value', base);
  end if;
  raise exception 'unknown trait %', left(t, 80) using errcode = '22023';
end $$;

-- ---------------------------------------------------------------------------
-- Sheets of either game
-- ---------------------------------------------------------------------------

create function public.sheet_value(p_system text, p_path text[], v jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if p_system = 'coc7' then return public.coc_value(p_path, v); end if;
  return public.v5_value(p_path, v);
end $$;

create function public.sheet_sanitize(p_system text, d jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if p_system = 'coc7' then return public.coc_sanitize(d); end if;
  return public.v5_sanitize(d);
end $$;

create or replace function public.create_character(p_chronicle uuid, p_name text, p_data jsonb,
                                                   p_source text default 'manual', p_owner uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := coalesce(p_owner, auth.uid());
  game text;
  ch uuid;
begin
  if not public.is_member(p_chronicle) then
    raise exception 'join the chronicle first' using errcode = '42501';
  end if;
  if owner <> auth.uid() and not (public.is_storyteller(p_chronicle) and exists (
       select 1 from public.chronicle_members where chronicle_id = p_chronicle and user_id = owner)) then
    raise exception 'only storytellers create characters for other members' using errcode = '42501';
  end if;
  select system into game from public.chronicles where id = p_chronicle;
  insert into public.characters (chronicle_id, owner_id, name, system, data, source)
  values (p_chronicle, owner, btrim(p_name), game, public.sheet_sanitize(game, coalesce(p_data, '{}'::jsonb)),
          coalesce(p_source, 'manual'))
  returning id into ch;
  return ch;
end $$;

create or replace function public.replace_character_data(p_id uuid, p_data jsonb, p_source text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.characters;
begin
  select * into c from public.characters where id = p_id for update;
  if c.id is null or not ((c.owner_id = auth.uid() and public.is_member(c.chronicle_id))
                          or public.is_storyteller(c.chronicle_id)) then
    raise exception 'not your character' using errcode = '42501';
  end if;
  update public.characters
     set data = public.sheet_sanitize(c.system, p_data), source = coalesce(p_source, source)
   where id = p_id
  returning data into c.data;
  return c.data;
end $$;

create or replace function public.patch_character(p_id uuid, p_path text[], p_value jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.characters;
  v jsonb;
begin
  select * into c from public.characters where id = p_id for update;
  if c.id is null or not ((c.owner_id = auth.uid() and public.is_member(c.chronicle_id))
                          or public.is_storyteller(c.chronicle_id)) then
    raise exception 'not your character' using errcode = '42501';
  end if;
  if coalesce(array_length(p_path, 1), 0) not between 1 and 2 then
    raise exception 'bad sheet path' using errcode = '22023';
  end if;
  if pg_column_size(p_value) > 65536 then
    raise exception 'that value is too large' using errcode = '22023';
  end if;
  v := public.sheet_value(c.system, p_path, p_value);
  if array_length(p_path, 1) = 2 and jsonb_typeof(c.data -> p_path[1]) is distinct from 'object' then
    c.data := jsonb_set(c.data, array[p_path[1]], '{}'::jsonb, true);
  end if;
  c.data := jsonb_set(c.data, p_path, v, true);
  if c.system = 'coc7' and p_path[1] in ('skills', 'weapons') then c.data := public.coc_sync(c.data); end if;
  update public.characters set data = c.data where id = p_id returning data into c.data;
  return c.data;
end $$;

-- ---------------------------------------------------------------------------
-- The game in chronicles, invites and the roster
-- ---------------------------------------------------------------------------

drop function public.create_chronicle(text, text);
create function public.create_chronicle(p_name text, p_description text default '', p_system text default 'vtm5')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  c uuid;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if coalesce(p_system, '') not in ('vtm5', 'coc7') then
    raise exception 'choose Vampire or Call of Cthulhu' using errcode = '22023';
  end if;
  insert into public.chronicles (name, description, system, created_by)
  values (btrim(p_name), coalesce(p_description, ''), p_system, auth.uid()) returning id into c;
  insert into public.chronicle_members (chronicle_id, user_id, role) values (c, auth.uid(), 'storyteller');
  perform public.add_table(c, 'Main table');
  return c;
end $$;

drop function public.invite_info(text);
create function public.invite_info(p_code text)
returns table (chronicle_name text, table_name text, system text)
language sql stable security definer set search_path = '' as $$
  select c.name, g.name, c.system
    from public.table_invites i
    join public.game_tables g on g.id = i.table_id
    join public.chronicles c on c.id = i.chronicle_id
   where i.code = lower(btrim(p_code)) and auth.uid() is not null;
$$;

-- The line under a character's name at the table: a clan, or an investigator's occupation.
create or replace function public.table_roster(p_table uuid)
returns table (user_id uuid, display_name text, character_id uuid, character_name text,
               clan text, portrait_path text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.at_table(p_table) then
    raise exception 'you are not at this table' using errcode = '42501';
  end if;
  return query
    select s.user_id, p.display_name, c.id, c.name,
           coalesce(case c.system when 'coc7' then c.data -> 'occupation' ->> 'name' else c.data ->> 'clan' end, ''),
           c.portrait_path
      from public.seats s
      join public.profiles p on p.id = s.user_id
      left join public.characters c on c.id = s.character_id
     where s.table_id = p_table
     order by p.display_name;
end $$;

-- ---------------------------------------------------------------------------
-- Who may roll at a table, and for which game
-- ---------------------------------------------------------------------------

create or replace function public.roller_name(p_table uuid, p_character uuid, p_npc uuid, p_as text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  shown text;
begin
  if nullif(btrim(coalesce(p_as, '')), '') is not null then return left(btrim(p_as), 60); end if;
  if p_character is not null then
    select name into shown from public.characters where id = p_character;
    return coalesce(shown, 'A character');
  end if;
  if p_npc is not null then
    -- a public NPC roll names the NPC only if that NPC was revealed to this table
    select n.name into shown from public.npcs n
     where n.id = p_npc
       and exists (select 1 from public.reveals r where r.npc_id = n.id and r.table_id = p_table);
    if shown is null then
      select case c.system when 'coc7' then 'The Keeper' else 'The Storyteller' end into shown
        from public.game_tables g join public.chronicles c on c.id = g.chronicle_id where g.id = p_table;
    end if;
    return shown;
  end if;
  select display_name into shown from public.profiles where id = auth.uid();
  return coalesce(shown, 'Someone');
end $$;

create function public.table_context(p_table uuid, p_character uuid, p_npc uuid, p_system text,
                                     out chronicle uuid, out storyteller boolean, out sheet jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  ch public.characters;
  game text;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select c.id, c.system into chronicle, game
    from public.game_tables g join public.chronicles c on c.id = g.chronicle_id where g.id = p_table;
  if chronicle is null or not public.at_table(p_table) then
    raise exception 'you are not at this table' using errcode = '42501';
  end if;
  if game <> p_system then
    raise exception 'this table plays %', case game when 'coc7' then 'Call of Cthulhu' else 'Vampire' end
      using errcode = '22023';
  end if;
  storyteller := public.is_storyteller(chronicle);
  if p_character is not null and p_npc is not null then
    raise exception 'roll for a character or an NPC, not both' using errcode = '22023';
  end if;
  if p_character is not null then
    select * into ch from public.characters where id = p_character for update;
    if ch.id is null or ch.chronicle_id <> chronicle then
      raise exception 'that character is not in this chronicle' using errcode = '42501';
    end if;
    if ch.owner_id <> auth.uid() and not storyteller then
      raise exception 'that is not your character' using errcode = '42501';
    end if;
    sheet := ch.data;
  elsif p_npc is not null then
    if not storyteller then raise exception 'only storytellers roll for NPCs' using errcode = '42501'; end if;
    if not exists (select 1 from public.npcs where id = p_npc and chronicle_id = chronicle) then
      raise exception 'that NPC is not in this chronicle' using errcode = '42501';
    end if;
  end if;
end $$;

-- the V5 dice functions all ask through this one
create or replace function public.roll_context(p_table uuid, p_character uuid, p_npc uuid,
                                               out chronicle uuid, out storyteller boolean, out sheet jsonb)
language plpgsql security definer set search_path = '' as $$
begin
  select t.chronicle, t.storyteller, t.sheet into chronicle, storyteller, sheet
    from public.table_context(p_table, p_character, p_npc, 'vtm5') t;
end $$;

-- ---------------------------------------------------------------------------
-- Percentile dice
-- ---------------------------------------------------------------------------

-- One units die and one tens die, plus a tens die for every bonus or penalty die: a bonus
-- keeps the lowest result, a penalty the highest. 00 and 0 together are 100.
create function public.coc_d100(p_bonus int, out tens int[], out units int, out result int)
language plpgsql volatile set search_path = '' as $$
begin
  units := public.d10() % 10;
  select array_agg(public.d10() % 10) into tens from generate_series(0, abs(p_bonus));
  select case when p_bonus >= 0 then min(v) else max(v) end into result
    from (select case when t = 0 and units = 0 then 100 else t * 10 + units end as v from unnest(tens) t) rolled;
end $$;

-- How well a percentile roll did against a value. Levels: 0 failure, 1 Regular, 2 Hard,
-- 3 Extreme, 4 critical. 01 is a critical. 100 is a fumble, and so is 96 or more when the
-- number needed at this difficulty is under 50. Luck can't buy a critical.
create function public.coc_eval(p_result int, p_value int, p_difficulty int, p_luck boolean default false)
returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  needed int := case p_difficulty when 3 then p_value / 5 when 2 then p_value / 2 else p_value end;
  fumble boolean := p_result >= 100 or (p_result >= 96 and needed < 50);
  level int;
begin
  level := case when fumble then 0
                when p_result = 1 and not p_luck then 4
                when p_result <= p_value / 5 then 3
                when p_result <= p_value / 2 then 2
                when p_result <= p_value then 1
                else 0 end;
  return jsonb_build_object(
    'level', level,
    'passed', level >= p_difficulty,
    'outcome', case when fumble then 'fumble'
                    when level < p_difficulty then 'failure'
                    else (array['regular', 'hard', 'extreme', 'critical'])[level] end);
end $$;

-- A roll about to be written, with everything the caller doesn't set filled in.
create function public.new_roll(p_table uuid, p_chronicle uuid, p_character uuid, p_npc uuid, p_as text,
                                p_kind text, p_label text, p_private boolean) returns public.rolls
language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.rolls;
begin
  r.id := gen_random_uuid();
  r.table_id := p_table;
  r.chronicle_id := p_chronicle;
  r.user_id := auth.uid();
  r.character_id := p_character;
  r.npc_id := p_npc;
  r.who := public.roller_name(p_table, p_character, p_npc, p_as);
  r.kind := p_kind;
  r.label := left(btrim(p_label), 120);
  r.parts := '[]'::jsonb;
  r.pool := 0;
  r.hunger := 0;
  r.regular := '{}';
  r.hunger_dice := '{}';
  r.successes := 0;
  r.outcome := '';
  r.flags := '{}';
  r.private := coalesce(p_private, false);
  r.rerolled := false;
  r.detail := '{}'::jsonb;
  r.created_at := clock_timestamp();
  return r;
end $$;

-- Ticks a skill for improvement on the sheet, or takes the tick away. A skill the
-- investigator never trained gets a line of its own. False when nothing changed.
create function public.coc_tick(p_character uuid, p_skill text, p_value int, p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  d jsonb;
  list jsonb;
  place int;
begin
  select data into d from public.characters where id = p_character for update;
  list := case when jsonb_typeof(d -> 'skills') = 'array' then d -> 'skills' else '[]'::jsonb end;
  select o - 1 into place from jsonb_array_elements(list) with ordinality x (e, o)
   where lower(btrim(e ->> 'name')) = lower(btrim(p_skill)) limit 1;
  if place is null then
    if not p_on then return false; end if;
    list := list || jsonb_build_array(jsonb_build_object('name', btrim(p_skill), 'value', p_value,
                                                         'occupational', false, 'improve', true));
  elsif coalesce(list -> place -> 'improve' = 'true'::jsonb, false) = p_on then
    return false;
  else
    list := jsonb_set(list, array[place::text, 'improve'], to_jsonb(p_on), true);
  end if;
  update public.characters set data = jsonb_set(d, '{skills}', list, true) where id = p_character;
  return true;
end $$;

-- The verdict on a check, worked out from its dice, and the tick that comes with it. A
-- success ticks the skill, unless it took a bonus die or Luck, or the skill never improves
-- this way. detail.ticked says this very roll ticked it, so a verdict that turns to failure
-- (the Keeper made it Hard, the player spent Luck) takes the tick back. A hidden roll the
-- Keeper makes for someone's investigator never ticks: the tick would give it away.
create function public.coc_judge(r public.rolls) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  luck int := public.jint(r.detail -> 'luck', 0, 99, 0);
  verdict jsonb := public.coc_eval(public.jint(r.detail -> 'result', 1, 100, 100), r.pool, r.difficulty, luck > 0);
  skill text := r.detail ->> 'skill';
  ticked boolean := coalesce(r.detail -> 'ticked' = 'true'::jsonb, false);
  earned boolean;
begin
  r.successes := (verdict ->> 'level')::int;
  r.outcome := verdict ->> 'outcome';
  if skill is not null and r.character_id is not null then
    earned := (verdict ->> 'passed')::boolean and luck = 0
              and public.jint(r.detail -> 'bonus', -2, 2, 0) <= 0
              and lower(skill) not in ('credit rating', 'cthulhu mythos')
              and not (r.private and r.user_id is distinct from
                       (select owner_id from public.characters where id = r.character_id));
    if earned and not ticked then
      ticked := public.coc_tick(r.character_id, skill, r.pool, true);
    elsif ticked and not earned then
      perform public.coc_tick(r.character_id, skill, r.pool, false);
      ticked := false;
    end if;
    r.detail := r.detail || jsonb_build_object('ticked', ticked);
  end if;
  return r;
end $$;

-- A percentile roll at a table.
--   p_trait: 'char:STR', 'skill:Spot Hidden' or 'luck', read from the sheet
--   p_value: a number to roll under instead ("roll 45 or less")
--   p_bonus: bonus dice, or penalty dice when negative (two at most)
--   p_difficulty: 1 Regular, 2 Hard, 3 Extreme
create function public.roll_check(
  p_table uuid,
  p_character uuid default null,
  p_trait text default null,
  p_value int default null,
  p_bonus int default 0,
  p_difficulty int default 1,
  p_label text default null,
  p_private boolean default false,
  p_npc uuid default null,
  p_as text default null
) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  ctx record;
  trait jsonb;
  dice record;
  r public.rolls;
begin
  select * into ctx from public.table_context(p_table, p_character, p_npc, 'coc7');
  if coalesce(p_difficulty, 1) not between 1 and 3 then
    raise exception 'a check is Regular, Hard or Extreme' using errcode = '22023';
  end if;
  if p_value is not null then
    trait := jsonb_build_object('name', 'Target', 'value', greatest(0, least(p_value, 999)));
  elsif p_character is null then
    raise exception 'choose an investigator to roll their skills, or roll against a number' using errcode = '22023';
  elsif nullif(btrim(coalesce(p_trait, '')), '') is null then
    raise exception 'pick a skill or a characteristic' using errcode = '22023';
  else
    trait := public.coc_trait(ctx.sheet, btrim(p_trait));
  end if;
  r := public.new_roll(p_table, ctx.chronicle, p_character, p_npc, case when ctx.storyteller then p_as end, 'check',
                       coalesce(nullif(btrim(coalesce(p_label, '')), ''),
                                case when p_value is null then trait ->> 'name' else 'Percentile roll' end), p_private);
  p_bonus := greatest(-2, least(2, coalesce(p_bonus, 0)));
  select * into dice from public.coc_d100(p_bonus);
  r.parts := jsonb_build_array(trait - 'skill');
  r.pool := (trait ->> 'value')::int;
  r.difficulty := coalesce(p_difficulty, 1);
  r.detail := jsonb_strip_nulls(jsonb_build_object(
    'trait', case when p_value is null then split_part(btrim(p_trait), ':', 1) else 'value' end,
    'skill', trait -> 'skill', 'bonus', p_bonus, 'tens', dice.tens, 'units', dice.units,
    'result', dice.result, 'luck', 0));
  r := public.coc_judge(r);
  insert into public.rolls select r.*;
  return r;
end $$;

-- Skills used in a fight are never pushed: another attack comes with the next round.
create function public.coc_combat(p_skill text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(lower(btrim(p_skill)) ~ '^(fighting|firearms)($|\s*\()' or lower(btrim(p_skill)) = 'dodge', false);
$$;

-- Your own skill or characteristic roll, as long as Luck or a push may still change it.
create function public.coc_own_check(p_roll uuid) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  r public.rolls;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into r from public.rolls where id = p_roll for update;
  if r.id is null or not public.at_table(r.table_id) then
    raise exception 'roll not found' using errcode = '42501';
  end if;
  if r.user_id is distinct from auth.uid() then
    raise exception 'only the player who rolled can change it' using errcode = '42501';
  end if;
  -- what follows may change the sheet, so it has to be yours still
  if r.character_id is not null and not public.is_storyteller(r.chronicle_id) and not exists (
       select 1 from public.characters where id = r.character_id and owner_id = auth.uid()) then
    raise exception 'that is not your character' using errcode = '42501';
  end if;
  if r.kind = 'push' then raise exception 'a pushed roll stands' using errcode = '22023'; end if;
  if r.kind <> 'check' or r.detail ->> 'trait' = 'luck' then
    raise exception 'only skill and characteristic rolls can be changed' using errcode = '22023';
  end if;
  if r.rerolled then raise exception 'this roll was already pushed' using errcode = '22023'; end if;
  if r.outcome = 'fumble' then raise exception 'a fumble stands' using errcode = '22023'; end if;
  return r;
end $$;

-- Push a failed skill or characteristic roll: the same roll once more.
create function public.push_check(p_roll uuid) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  old public.rolls := public.coc_own_check(p_roll);
  dice record;
  r public.rolls;
begin
  if old.successes >= old.difficulty then
    raise exception 'only a failed roll can be pushed' using errcode = '22023';
  end if;
  if public.jint(old.detail -> 'luck', 0, 99, 0) > 0 then
    raise exception 'push a roll or spend Luck on it, not both' using errcode = '22023';
  end if;
  if public.coc_combat(old.detail ->> 'skill') then
    raise exception 'rolls in a fight are never pushed' using errcode = '22023';
  end if;
  update public.rolls set rerolled = true where id = old.id;
  select * into dice from public.coc_d100(public.jint(old.detail -> 'bonus', -2, 2, 0));
  r := old;
  r.id := gen_random_uuid();
  r.created_at := clock_timestamp();
  r.kind := 'push';
  r.parent_id := old.id;
  r.effect := null;
  r.detail := (old.detail - 'ticked') || jsonb_build_object('tens', dice.tens, 'units', dice.units, 'result', dice.result);
  r := public.coc_judge(r);
  insert into public.rolls select r.*;
  return r;
end $$;

-- Spend Luck, a point for a point, to bring your own skill or characteristic roll down to
-- a level of success it missed.
create function public.spend_luck(p_roll uuid, p_level int default 1) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  r public.rolls := public.coc_own_check(p_roll);
  spent int := public.jint(r.detail -> 'luck', 0, 99, 0);  -- on this roll already
  target int;
  cost int;
  luck int;
begin
  if r.character_id is null then
    raise exception 'only investigators have Luck to spend' using errcode = '22023';
  end if;
  if coalesce(p_level, 0) not between 1 and 3 then
    raise exception 'spend Luck for a Regular, Hard or Extreme success' using errcode = '22023';
  end if;
  target := r.pool / (array[1, 2, 5])[p_level];
  cost := public.jint(r.detail -> 'result', 1, 100, 100) - target;
  if cost < 1 then raise exception 'the roll is that good already' using errcode = '22023'; end if;
  if target < 1 then raise exception 'no amount of Luck reaches that' using errcode = '22023'; end if;
  select public.jint(data -> 'luck', 0, 99, 0) into luck from public.characters where id = r.character_id for update;
  if luck < cost then
    raise exception 'that takes % Luck, and there is only %', cost, luck using errcode = '22023';
  end if;
  update public.characters set data = jsonb_set(data, '{luck}', to_jsonb(luck - cost), true) where id = r.character_id;
  r.detail := r.detail || jsonb_build_object('luck', spent + cost, 'result', target);
  r.effect := 'Luck ' || (luck + spent) || ' → ' || (luck - cost);
  r := public.coc_judge(r);
  update public.rolls set successes = r.successes, outcome = r.outcome, detail = r.detail, effect = r.effect
   where id = r.id;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Damage and other dice: 1D6+1, 1D8+DB, 2D6+4, 1D3+half DB
-- ---------------------------------------------------------------------------

-- One term of a formula: dice, a number, or the damage bonus (itself dice or a number).
create function public.roll_term(p_term text, p_db text, p_max boolean) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  dice int[] := '{}';
  value int := 0;
  part jsonb;
  m text[];
  n int;
  sides int;
begin
  if p_term in ('DB', 'HALFDB') then
    for m in select regexp_matches(p_db, '([+-]?)([0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4})', 'g') loop
      part := public.roll_term(m[2], null, p_max);
      dice := dice || array(select jsonb_array_elements_text(part -> 'dice')::int);
      value := value + case when m[1] = '-' then -1 else 1 end * (part ->> 'value')::int;
    end loop;
    if p_term = 'HALFDB' then value := trunc(value / 2.0)::int; end if;
    return jsonb_build_object('text', case when p_term = 'DB' then 'DB ' else 'half DB ' end || ltrim(p_db, '+'),
                              'dice', dice, 'value', value);
  end if;
  if position('D' in p_term) = 0 then
    return jsonb_build_object('text', p_term, 'dice', dice, 'value', p_term::int);
  end if;
  n := coalesce(nullif(split_part(p_term, 'D', 1), ''), '1')::int;
  sides := split_part(p_term, 'D', 2)::int;
  if n < 1 or sides < 2 then
    raise exception 'there is no such thing as %', p_term using errcode = '22023';
  end if;
  select array_agg(case when p_max then sides else 1 + floor(random() * sides)::int end) into dice
    from generate_series(1, n);
  return jsonb_build_object('text', n || 'D' || sides, 'dice', dice, 'value', (select sum(x) from unnest(dice) x));
end $$;

-- A whole formula. p_mode is 'roll', or what an Extreme success does to damage: 'max'
-- (everything at its highest) or 'impale' (the same, and the weapon's own dice once more).
create function public.roll_formula(p_formula text, p_db text, p_mode text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  f text := replace(translate(upper(regexp_replace(coalesce(p_formula, ''), '\s', '', 'g')), '−–', '--'), '½', 'HALF');
  db text := translate(upper(regexp_replace(coalesce(p_db, ''), '\s', '', 'g')), '−–', '--');
  terms jsonb := '[]'::jsonb;
  total int := 0;
  again boolean;
  part jsonb;
  m text[];
begin
  if char_length(f) > 60
     or f !~ '^[+-]?(HALFDB|DB|[0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4})([+-](HALFDB|DB|[0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4}))*$' then
    raise exception 'write dice like 1D6+1 or 1D8+DB' using errcode = '22023';
  end if;
  if p_mode not in ('roll', 'max', 'impale') then
    raise exception 'unknown kind of damage' using errcode = '22023';
  end if;
  if f ~ 'DB' and p_db is null then
    raise exception 'there is no sheet here to read the damage bonus from: write it out' using errcode = '22023';
  end if;
  if char_length(db) > 30 or db !~ '^[+-]?([0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4})([+-]([0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4}))*$' then
    db := '0';
  end if;
  foreach again in array case when p_mode = 'impale' then array[false, true] else array[false] end loop
    for m in select regexp_matches(f, '([+-]?)(HALFDB|DB|[0-9]{0,2}D[0-9]{1,4}|[0-9]{1,4})', 'g') loop
      continue when again and m[2] in ('DB', 'HALFDB');
      part := public.roll_term(m[2], db, p_mode <> 'roll' and not again);
      if m[1] = '-' then part := part || jsonb_build_object('value', -(part ->> 'value')::int); end if;
      if again then part := part || '{"again": true}'::jsonb; end if;
      terms := terms || jsonb_build_array(part);
      total := total + (part ->> 'value')::int;
    end loop;
  end loop;
  return jsonb_build_object('formula', f, 'mode', p_mode, 'terms', terms, 'total', greatest(0, total));
end $$;

create function public.roll_dice(p_table uuid, p_formula text, p_character uuid default null, p_npc uuid default null,
                                 p_label text default null, p_mode text default 'roll',
                                 p_private boolean default false, p_as text default null)
returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  ctx record;
  r public.rolls;
begin
  select * into ctx from public.table_context(p_table, p_character, p_npc, 'coc7');
  r := public.new_roll(p_table, ctx.chronicle, p_character, p_npc, case when ctx.storyteller then p_as end, 'dice',
                       coalesce(nullif(btrim(coalesce(p_label, '')), ''), 'Dice'), p_private);
  r.detail := public.roll_formula(p_formula,
                                  case when p_character is not null then coalesce(ctx.sheet ->> 'damageBonus', '0') end,
                                  coalesce(p_mode, 'roll'));
  r.pool := (select count(*) from jsonb_array_elements(r.detail -> 'terms') t, jsonb_array_elements(t -> 'dice') x);
  r.successes := (r.detail ->> 'total')::int;
  r.outcome := 'total';
  insert into public.rolls select r.*;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Sanity
-- ---------------------------------------------------------------------------

-- A Sanity roll. p_loss is written as in a scenario, "1/1D6": lost on a success / on a
-- failure; a single value is lost on a failure only. A fumble loses all it can. The loss
-- comes off the sheet at once.
create function public.sanity_check(p_table uuid, p_character uuid, p_loss text, p_label text default null,
                                    p_private boolean default false)
returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  ctx record;
  losses text[] := string_to_array(regexp_replace(coalesce(p_loss, ''), '\s', '', 'g'), '/');
  dice record;
  verdict jsonb;
  loss jsonb;
  before int;
  lost int;
  r public.rolls;
begin
  if p_character is null then raise exception 'choose an investigator' using errcode = '22023'; end if;
  select * into ctx from public.table_context(p_table, p_character, null, 'coc7');
  if array_length(losses, 1) = 1 then losses := array['0', losses[1]]; end if;
  if coalesce(array_length(losses, 1), 0) <> 2 then
    raise exception 'write the loss like 1/1D6: on a success / on a failure' using errcode = '22023';
  end if;
  -- both halves have to be dice, whichever one the roll needs
  perform public.roll_formula(losses[1], null, 'max'), public.roll_formula(losses[2], null, 'max');
  before := public.jint(ctx.sheet -> 'san' -> 'current', 0, 99, 50);
  select * into dice from public.coc_d100(0);
  verdict := public.coc_eval(dice.result, before, 1);
  loss := public.roll_formula(losses[case when (verdict ->> 'passed')::boolean then 1 else 2 end], null,
                              case when verdict ->> 'outcome' = 'fumble' then 'max' else 'roll' end);
  lost := least(before, (loss ->> 'total')::int);
  if lost > 0 then
    update public.characters
       set data = jsonb_set(data, '{san}',
                            coalesce(case when jsonb_typeof(data -> 'san') = 'object' then data -> 'san' end, '{}'::jsonb)
                            || jsonb_build_object('current', before - lost), true)
     where id = p_character;
  end if;
  r := public.new_roll(p_table, ctx.chronicle, p_character, null, null, 'sanity',
                       coalesce(nullif(btrim(coalesce(p_label, '')), ''), 'Sanity'), p_private);
  r.parts := jsonb_build_array(jsonb_build_object('name', 'Sanity', 'value', before));
  r.pool := before;
  r.successes := case when (verdict ->> 'passed')::boolean then 1 else 0 end;
  r.outcome := case when verdict ->> 'outcome' = 'fumble' then 'fumble' when r.successes = 1 then 'success' else 'failure' end;
  r.flags := array_remove(array[
    case when lost >= 5 then 'int_roll' end,
    case when before - lost = 0 then 'san_zero' when lost > 0 and lost * 5 >= before then 'san_fifth' end], null);
  r.effect := case when lost = 0 then 'Sanity stays at ' || before
                   else 'Sanity ' || before || ' → ' || (before - lost) end;
  r.detail := jsonb_build_object('trait', 'san', 'bonus', 0, 'tens', dice.tens, 'units', dice.units,
                                 'result', dice.result, 'losses', array_to_string(losses, '/'),
                                 'loss', loss, 'before', before, 'after', before - lost);
  insert into public.rolls select r.*;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- The development phase
-- ---------------------------------------------------------------------------

-- Between sessions: every ticked skill rolls a hundred-sided die, and over its value (or
-- over 95) it gains a ten-sided die's worth. Reaching 90 in a skill is worth 2D6 Sanity.
-- p_luck also tries to win back Luck the same way, for tables that spend it. The ticks are
-- cleared, and the sheet keeps a log in MundusMaker's own shape.
create function public.development_phase(p_table uuid, p_character uuid, p_luck boolean default false,
                                         p_private boolean default false)
returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  ctx record;
  d jsonb;
  s jsonb;
  skills jsonb := '[]'::jsonb;
  results jsonb := '[]'::jsonb;
  mastered jsonb := '[]'::jsonb;
  detail jsonb;
  log jsonb;
  name text;
  before int;
  roll int;
  gain int;
  better int := 0;
  r public.rolls;
begin
  if p_character is null then raise exception 'choose an investigator' using errcode = '22023'; end if;
  select * into ctx from public.table_context(p_table, p_character, null, 'coc7');
  d := ctx.sheet;
  for s in select e from jsonb_array_elements(case when jsonb_typeof(d -> 'skills') = 'array'
                                                   then d -> 'skills' else '[]'::jsonb end)
                         with ordinality x (e, o) order by o loop
    if s -> 'improve' = 'true'::jsonb then
      name := coalesce(s ->> 'name', 'Skill');
      before := public.jint(s -> 'value', 0, 999, 0);
      if lower(btrim(name)) in ('cthulhu mythos', 'credit rating') then
        results := results || jsonb_build_array(jsonb_build_object('name', name, 'before', before, 'skipped', true,
                                                'reason', name || ' does not use improvement checks.'));
      else
        roll := 1 + floor(random() * 100)::int;
        gain := case when roll > before or roll > 95 then greatest(0, least(public.d10(), 99 - before)) else 0 end;
        results := results || jsonb_build_array(jsonb_build_object('name', name, 'before', before, 'roll', roll,
                                                'improved', roll > before or roll > 95, 'gain', gain, 'after', before + gain));
        if gain > 0 then
          better := better + 1;
          s := s || jsonb_build_object('value', before + gain);
          if before < 90 and before + gain >= 90 then mastered := mastered || to_jsonb(name); end if;
        end if;
      end if;
      s := s || '{"improve": false}'::jsonb;
    end if;
    skills := skills || jsonb_build_array(s);
  end loop;
  if jsonb_array_length(results) = 0 and not coalesce(p_luck, false) then
    raise exception 'no skill is ticked for improvement' using errcode = '22023';
  end if;

  detail := jsonb_build_object('results', results);
  if jsonb_array_length(results) > 0 then
    d := public.coc_sync(jsonb_set(d, '{skills}', skills, true));
    log := case when jsonb_typeof(d -> 'development' -> 'log') = 'array' then d -> 'development' -> 'log' else '[]'::jsonb end
           || jsonb_build_array(jsonb_build_object(
                'at', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'results', results));
    while jsonb_array_length(log) > 30 loop log := log - 0; end loop;
    d := jsonb_set(d, '{development}', jsonb_build_object('log', log), true);
  end if;
  if jsonb_array_length(mastered) > 0 then
    before := public.jint(d -> 'san' -> 'current', 0, 99, 50);
    gain := 0;
    for roll in 1..jsonb_array_length(mastered) loop
      gain := gain + 2 + floor(random() * 6)::int + floor(random() * 6)::int;
    end loop;
    gain := greatest(0, least(gain, public.jint(d -> 'san' -> 'max', 0, 99, 99) - before));
    d := jsonb_set(d, '{san}', coalesce(case when jsonb_typeof(d -> 'san') = 'object' then d -> 'san' end, '{}'::jsonb)
                               || jsonb_build_object('current', before + gain), true);
    detail := detail || jsonb_build_object('sanity', jsonb_build_object('before', before, 'gain', gain,
                                           'after', before + gain, 'skills', mastered));
  end if;
  if coalesce(p_luck, false) then
    before := public.jint(d -> 'luck', 0, 99, 50);
    roll := 1 + floor(random() * 100)::int;
    gain := case when roll > before then least(public.d10(), 99 - before) else 0 end;
    d := jsonb_set(d, '{luck}', to_jsonb(before + gain), true);
    detail := detail || jsonb_build_object('luck', jsonb_build_object('before', before, 'roll', roll,
                                           'gain', gain, 'after', before + gain));
    if gain > 0 then better := better + 1; end if;
  end if;
  update public.characters set data = d where id = p_character;

  r := public.new_roll(p_table, ctx.chronicle, p_character, null, null, 'improve', 'Development phase', p_private);
  r.pool := jsonb_array_length(results);
  r.successes := better;
  r.outcome := case when better > 0 then 'improved' else 'unchanged' end;
  r.detail := detail;
  insert into public.rolls select r.*;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- A difficulty set afterwards, in either game
-- ---------------------------------------------------------------------------

create or replace function public.set_roll_difficulty(p_roll uuid, p_difficulty int) returns public.rolls
language plpgsql security definer set search_path = '' as $$
declare
  old public.rolls;
  verdict jsonb;
  r public.rolls;
begin
  select * into old from public.rolls where id = p_roll for update;
  if old.id is null or not public.is_storyteller(old.chronicle_id) then
    raise exception 'only storytellers set difficulties' using errcode = '42501';
  end if;
  if old.kind in ('check', 'push') then
    if coalesce(p_difficulty, 1) not between 1 and 3 then
      raise exception 'a check is Regular, Hard or Extreme' using errcode = '22023';
    end if;
    old.difficulty := coalesce(p_difficulty, 1);
    old := public.coc_judge(old);
    update public.rolls
       set difficulty = old.difficulty, successes = old.successes, outcome = old.outcome, detail = old.detail
     where id = p_roll
    returning * into r;
    return r;
  end if;
  if old.kind not in ('pool', 'reroll', 'tracker') then
    raise exception 'this roll has no difficulty' using errcode = '22023';
  end if;
  if p_difficulty is not null and (p_difficulty < 1 or p_difficulty > 15) then
    raise exception 'difficulty must be between 1 and 15' using errcode = '22023';
  end if;
  verdict := public.v5_eval(old.regular, old.hunger_dice, p_difficulty);
  update public.rolls
     set difficulty = p_difficulty, successes = (verdict ->> 'successes')::int, outcome = verdict ->> 'outcome',
         flags = array(select jsonb_array_elements_text(verdict -> 'flags'))
   where id = p_roll
  returning * into r;
  return r;
end $$;

-- ---------------------------------------------------------------------------
-- Function privileges: new functions are callable by everyone until told otherwise
-- ---------------------------------------------------------------------------

revoke execute on function
  public.coc_characteristics(), public.coc_backstory(), public.coc_value(text[], jsonb), public.coc_object(text, jsonb),
  public.coc_sanitize(jsonb), public.coc_sync(jsonb), public.coc_skill_base(text, jsonb), public.coc_trait(jsonb, text),
  public.sheet_value(text, text[], jsonb), public.sheet_sanitize(text, jsonb), public.coc_eval(int, int, int, boolean),
  public.coc_combat(text), public.create_chronicle(text, text, text), public.invite_info(text),
  public.roll_check(uuid, uuid, text, int, int, int, text, boolean, uuid, text), public.push_check(uuid),
  public.spend_luck(uuid, int), public.roll_dice(uuid, text, uuid, uuid, text, text, boolean, text),
  public.sanity_check(uuid, uuid, text, text, boolean), public.development_phase(uuid, uuid, boolean, boolean),
  public.table_context(uuid, uuid, uuid, text), public.coc_d100(int),
  public.new_roll(uuid, uuid, uuid, uuid, text, text, text, boolean), public.coc_tick(uuid, text, int, boolean),
  public.coc_judge(public.rolls), public.coc_own_check(uuid), public.roll_term(text, text, boolean),
  public.roll_formula(text, text, text)
  from public, anon;

grant execute on function
  public.coc_characteristics(), public.coc_backstory(), public.coc_value(text[], jsonb), public.coc_object(text, jsonb),
  public.coc_sanitize(jsonb), public.coc_sync(jsonb), public.coc_skill_base(text, jsonb), public.coc_trait(jsonb, text),
  public.sheet_value(text, text[], jsonb), public.sheet_sanitize(text, jsonb), public.coc_eval(int, int, int, boolean),
  public.coc_combat(text), public.create_chronicle(text, text, text), public.invite_info(text),
  public.roll_check(uuid, uuid, text, int, int, int, text, boolean, uuid, text), public.push_check(uuid),
  public.spend_luck(uuid, int), public.roll_dice(uuid, text, uuid, uuid, text, text, boolean, text),
  public.sanity_check(uuid, uuid, text, text, boolean), public.development_phase(uuid, uuid, boolean, boolean)
  to authenticated;

-- the rest are helpers of the functions above: nobody calls them directly
revoke execute on function
  public.table_context(uuid, uuid, uuid, text), public.coc_d100(int),
  public.new_roll(uuid, uuid, uuid, uuid, text, text, text, boolean), public.coc_tick(uuid, text, int, boolean),
  public.coc_judge(public.rolls), public.coc_own_check(uuid), public.roll_term(text, text, boolean),
  public.roll_formula(text, text, text)
  from authenticated;
