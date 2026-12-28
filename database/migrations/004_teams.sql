-- Rounds, files, teams and submissions.
--
-- Only admins read these tables directly. Participants, judges and screens get exactly what they may see
-- from functions that check who is asking. New functions answer with JSON; {"error": code} means refused.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table app.files (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(name) between 1 and 150),
  type       text not null check (type in ('pptx', 'pdf', 'png', 'jpg')),
  body       bytea not null check (length(body) between 1 and 15728640),
  created_at timestamptz not null default now()
);

create table app.rounds (
  n               int primary key check (n between 0 and 9),
  name            text not null check (length(name) between 1 and 60),
  opens_at        timestamptz,
  closes_at       timestamptz check (closes_at > opens_at),
  fields          jsonb not null default '[]',
  disqualify_late boolean not null default false,
  template_id     uuid references app.files,
  marks_open      boolean not null default false,
  published_at    timestamptz,
  constraint both_dates check ((opens_at is null) = (closes_at is null))
);
insert into app.rounds (n, name, fields) values (0, 'Round 0', '[{"key": "ppt", "label": "Presentation on Google Drive", "kind": "drive", "required": true}]');

-- What judges mark. Never sent to participants.
create table app.rubrics (
  round_n  int primary key references app.rounds on delete cascade,
  criteria jsonb not null
);

create table app.teams (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (name ~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$'),
  code         text not null unique check (code ~ '^[A-Z2-9]{8}$'),
  lead_id      uuid not null references app.users,
  statement_id uuid not null references app.statements,
  created_at   timestamptz not null default now(),
  locked_at    timestamptz,
  deleted_at   timestamptz,
  deleted_members uuid[]
);
create unique index team_name on app.teams (name) where deleted_at is null;
create index on app.teams (statement_id);
create index on app.teams (lead_id);

create table app.members (
  user_id   uuid primary key references app.users,
  team_id   uuid not null references app.teams on delete cascade,
  joined_at timestamptz not null default now()
);
create index on app.members (team_id);

-- A team's place in each round it reached.
create table app.entries (
  team_id uuid not null references app.teams on delete cascade,
  round_n int not null references app.rounds,
  state   text not null default 'active' check (state in ('active', 'qualified', 'not_qualified', 'disqualified')),
  primary key (round_n, team_id)
);
create index on app.entries (team_id);

create table app.submissions (
  team_id     uuid not null,
  round_n     int not null,
  description text not null default '',
  links       jsonb not null default '{}',
  by_id       uuid not null references app.users,
  at          timestamptz not null default now(),
  primary key (round_n, team_id),
  foreign key (round_n, team_id) references app.entries on delete cascade
);
create index on app.submissions (team_id);

do $$ declare t text; begin
  foreach t in array array['files', 'rounds', 'rubrics', 'teams', 'members', 'entries', 'submissions'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('create policy admin_reads_all on app.%I for select to yantra_api using ((select app.my_role()) = ''admin'')', t);
    execute format('grant select on app.%I to yantra_api', t);
  end loop;
end $$;
create policy dated on app.rounds for select to yantra_api using (opens_at is not null);

-- ---------------------------------------------------------------- helpers, not callable by the website

create function app.new_code() returns text language plpgsql volatile set search_path = '' as $$
declare v text; b bytea;
begin
  loop -- 32 letters and digits without I, O, 0 and 1
    b := extensions.gen_random_bytes(8);
    select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(b, i) % 32 + 1, 1), '') into v from generate_series(0, 7) i;
    exit when not exists (select from app.teams where code = v);
  end loop;
  return v;
end $$;

-- Google puts the registration number after many names.
create function app.clean(p_name text) returns text language sql immutable set search_path = '' as
$$ select regexp_replace(p_name, '\s+[0-9]{2}[A-Z]{3}[0-9]{4}$', '') $$;

-- Once Round 0 has been submitted, or its deadline has passed, a team stays as it is.
create function app.team_locked(t app.teams) returns boolean language sql stable security definer set search_path = '' as
$$ select t.locked_at is not null or coalesce((select closes_at <= now() from app.rounds where n = 0), false) $$;

-- Someone in a team or on a panel must leave it before their role changes.
create function app.guard_role() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.role <> new.role and exists (select from app.members where user_id = old.id) then raise exception 'in_a_team'; end if;
  if old.role <> new.role and exists (select from app.panel_judges where judge_id = old.id) then raise exception 'on_a_panel'; end if;
  return new;
end $$;
create trigger guard_role before update of role on app.users for each row execute function app.guard_role();

create function app.a_participant() returns app.users language plpgsql stable security definer set search_path = '' as $$
declare u app.users;
begin
  select * into u from app.users where id = app.me() and blocked_at is null and role = 'participant';
  if not found then raise exception 'forbidden'; end if;
  if u.reg_no is null or u.gender is null then raise exception 'profile_first'; end if;
  return u;
end $$;

create function app.registration_open() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select registration_opens_at <= now() and (registration_closes_at is null or now() < registration_closes_at) from app.event), false)
    and coalesce((select closes_at is null or now() < closes_at from app.rounds where n = 0), true)
$$;

-- The team I lead, held so that two changes at once cannot break its limits.
create function app.my_led_team() returns app.teams language plpgsql volatile security definer set search_path = '' as $$
declare t app.teams;
begin
  perform app.a_participant();
  select * into t from app.teams where lead_id = app.me() and deleted_at is null for update;
  if not found then raise exception 'lead_only'; end if;
  return t;
end $$;

create function app.link_ok(p_kind text, p_url text) returns boolean language sql immutable set search_path = '' as $$
  select length(p_url) <= 500 and p_url ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[^[:space:]"<>\\]*)?$' and case p_kind
    when 'drive' then p_url ~ '^https://(drive|docs)\.google\.com/.+'
    when 'github' then p_url ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+'
    else true end
$$;

-- A round shows to its teams once the one before it has been published.
create function app.round_visible(p_n int) returns boolean language sql stable security definer set search_path = '' as
$$ select p_n = 0 or exists (select from app.rounds where n = p_n - 1 and published_at is not null) $$;

-- ---------------------------------------------------------------- participants

create function app.my_team() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare t app.teams; v jsonb;
begin
  if app.my_role() is distinct from 'participant' then raise exception 'forbidden'; end if;
  select x.* into t from app.teams x join app.members m on m.team_id = x.id where m.user_id = app.me() and x.deleted_at is null;
  if not found then return jsonb_build_object('team', null, 'registration_open', app.registration_open()); end if;
  select jsonb_build_object('registration_open', app.registration_open(), 'team', jsonb_build_object(
    'name', t.name, 'code', t.code, 'locked', app.team_locked(t), 'lead', t.lead_id = app.me(),
    'track', tr.name, 'statement_id', s.id, 'statement', s.code || ' ' || s.title,
    'has_woman', exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id and u.gender = 'woman'),
    'members', (select jsonb_agg(jsonb_build_object('id', u.id, 'name', app.clean(u.name), 'email', u.email, 'reg_no', u.reg_no, 'lead', u.id = t.lead_id, 'me', u.id = app.me()) order by u.id <> t.lead_id, m.joined_at)
      from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
    'rounds', (select jsonb_agg(jsonb_build_object('n', r.n, 'name', r.name, 'opens_at', r.opens_at, 'closes_at', r.closes_at, 'fields', r.fields, 'disqualify_late', r.disqualify_late, 'template', r.template_id is not null,
        'state', case when e.state = 'disqualified' or r.published_at is not null then e.state else 'active' end,
        'submission', (select jsonb_build_object('description', b.description, 'links', b.links, 'at', b.at) from app.submissions b where b.team_id = t.id and b.round_n = r.n)) order by r.n)
      from app.entries e join app.rounds r on r.n = e.round_n where e.team_id = t.id and app.round_visible(r.n)))) into v
    from app.statements s join app.tracks tr on tr.id = s.track_id where s.id = t.statement_id;
  return v;
end $$;

create function app.create_team(p_name text, p_statement uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := upper(regexp_replace(btrim(p_name), '\s+', ' ', 'g')); v_id uuid;
begin
  perform app.a_participant();
  if not app.registration_open() then raise exception 'registration_closed'; end if;
  if exists (select from app.members where user_id = app.me()) then raise exception 'has_team'; end if;
  if not exists (select from app.statements s join app.tracks t on t.id = s.track_id where s.id = p_statement and s.published and t.published) then raise exception 'pick_statement'; end if;
  if v_name is null or v_name !~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$' then raise exception 'bad_team_name'; end if;
  insert into app.teams (name, code, lead_id, statement_id) values (v_name, app.new_code(), app.me(), p_statement) returning id into v_id;
  insert into app.members (user_id, team_id) values (app.me(), v_id);
  insert into app.entries (team_id, round_n) values (v_id, 0);
  return null;
exception when unique_violation then
  if exists (select from app.members where user_id = app.me()) then raise exception 'has_team'; end if;
  raise exception 'team_name_taken';
end $$;

create function app.join_team(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams;
begin
  perform app.a_participant();
  if not app.registration_open() then raise exception 'registration_closed'; end if;
  if exists (select from app.members where user_id = app.me()) then raise exception 'has_team'; end if;
  select * into t from app.teams where code = upper(btrim(p_code)) and deleted_at is null for update;
  if not found then raise exception 'bad_code'; end if;
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  if (select count(*) from app.members where team_id = t.id) >= 5 then raise exception 'team_full'; end if;
  insert into app.members (user_id, team_id) values (app.me(), t.id);
  return null;
exception when unique_violation then raise exception 'has_team';
end $$;

create function app.leave_team() returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams;
begin
  perform app.a_participant();
  select x.* into t from app.teams x join app.members m on m.team_id = x.id where m.user_id = app.me() and x.deleted_at is null for update of x;
  if not found then raise exception 'not_found'; end if;
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  if t.lead_id = app.me() then
    if (select count(*) from app.members where team_id = t.id) > 1 then raise exception 'lead_stays'; end if;
    delete from app.teams where id = t.id;
  else
    delete from app.members where user_id = app.me();
  end if;
  return null;
end $$;

create function app.remove_member(p_user uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team();
begin
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  if p_user = app.me() then raise exception 'lead_stays'; end if;
  delete from app.members where user_id = p_user and team_id = t.id;
  if not found then raise exception 'not_found'; end if;
  return null;
end $$;

create function app.replace_code() returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team();
begin
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  update app.teams set code = app.new_code() where id = t.id;
  return null;
end $$;

create function app.change_statement(p_statement uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team();
begin
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  if not exists (select from app.statements s join app.tracks x on x.id = s.track_id where s.id = p_statement and s.published and x.published) then raise exception 'pick_statement'; end if;
  update app.teams set statement_id = p_statement where id = t.id;
  return null;
end $$;

-- Sending again before the deadline replaces what was sent, so pressing twice does no harm.
create function app.submit(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team(); r app.rounds; f jsonb; v_links jsonb := '{}'; v_url text; v_text text := btrim(coalesce(p_description, '')); v_words int;
begin
  select * into r from app.rounds where n = p_round for share;
  if not found or not app.round_visible(p_round) or not exists (select from app.entries where team_id = t.id and round_n = p_round) then raise exception 'not_in_round'; end if;
  if r.opens_at is null or clock_timestamp() < r.opens_at then raise exception 'round_not_open'; end if;
  if clock_timestamp() >= r.closes_at then raise exception 'round_closed'; end if;
  if not exists (select from app.entries where team_id = t.id and round_n = p_round and state = 'active') then raise exception 'round_closed'; end if;
  if length(v_text) > 6000 then raise exception 'bad_content'; end if;
  if p_round = 0 then
    if (select count(*) from app.members where team_id = t.id) < 2 then raise exception 'team_small'; end if;
    if not exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id and u.gender = 'woman') then raise exception 'team_woman'; end if;
    v_words := (select count(*) from regexp_split_to_table(v_text, '\s+') w where w <> '');
    if v_words not between 200 and 300 then raise exception 'word_count'; end if;
  end if;
  for f in select * from jsonb_array_elements(r.fields) loop
    v_url := btrim(coalesce(p_links->>(f->>'key'), ''));
    if v_url = '' then
      if (f->>'required')::boolean then raise exception 'missing_link'; end if;
    elsif app.link_ok(f->>'kind', v_url) then v_links := v_links || jsonb_build_object(f->>'key', v_url);
    else raise exception 'bad_link'; end if;
  end loop;
  insert into app.submissions (team_id, round_n, description, links, by_id) values (t.id, p_round, v_text, v_links, app.me())
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = now();
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = t.id; end if;
  return null;
end $$;

-- The template of a round I am in, or any file for an admin. Returns the file's id.
create function app.round_template(p_round int) returns uuid language sql stable security definer set search_path = '' as $$
  select r.template_id from app.rounds r where r.n = p_round and (app.my_role() = 'admin' or (app.round_visible(r.n) and exists (
    select from app.entries e join app.members m on m.team_id = e.team_id join app.teams t on t.id = e.team_id where e.round_n = r.n and m.user_id = app.me() and t.deleted_at is null)))
$$;
create function app.template_file(p_round int) returns table (id uuid, name text, type text, body bytea) language sql stable security definer set search_path = '' as
$$ select f.id, f.name, f.type, f.body from app.files f where f.id = app.round_template(p_round) $$;

-- ---------------------------------------------------------------- admins

create function app.add_file(p_name text, p_type text, p_body bytea) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  perform app.require_admin();
  insert into app.files (name, type, body) values (p_name, p_type, p_body) returning id into v;
  perform app.write_log('file.added', p_name, jsonb_build_object('type', p_type, 'size', length(p_body), 'sha256', encode(sha256(p_body), 'hex')));
  return jsonb_build_object('id', v);
end $$;

create function app.save_round(p_n int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_n int := p_n; f jsonb; was jsonb; now_is jsonb; v_opens timestamptz := (p->>'opens_at')::timestamptz; v_closes timestamptz := (p->>'closes_at')::timestamptz; v_fields jsonb := coalesce(p->'fields', '[]');
begin
  perform app.require_admin();
  lock table app.rounds in share row exclusive mode;
  if v_n is null then select max(n) + 1 into v_n from app.rounds; if v_n > 9 then raise exception 'too_many_rounds'; end if;
  elsif not exists (select from app.rounds where n = v_n) then raise exception 'not_found'; end if;
  if jsonb_typeof(v_fields) <> 'array' or jsonb_array_length(v_fields) > 10 then raise exception 'bad_content'; end if;
  for f in select * from jsonb_array_elements(v_fields) loop
    if coalesce(f->>'key', '') !~ '^[a-z0-9_]{1,30}$' or length(btrim(coalesce(f->>'label', ''))) not between 1 and 60 or coalesce(f->>'kind', '') not in ('drive', 'github', 'link') or jsonb_typeof(f->'required') is distinct from 'boolean' then raise exception 'bad_content'; end if;
  end loop;
  if (select count(distinct x->>'key') from jsonb_array_elements(v_fields) x) <> jsonb_array_length(v_fields) then raise exception 'bad_content'; end if;
  if v_n = 0 and not exists (select from jsonb_array_elements(v_fields) x where x->>'key' = 'ppt' and x->>'kind' = 'drive' and (x->>'required')::boolean) then raise exception 'round0_ppt'; end if;
  select to_jsonb(r) into was from app.rounds r where n = v_n;
  if was->>'published_at' is not null then raise exception 'already_published'; end if;
  insert into app.rounds (n, name, opens_at, closes_at, fields, disqualify_late, template_id)
    values (v_n, btrim(p->>'name'), v_opens, v_closes, v_fields, coalesce((p->>'disqualify_late')::boolean, false), (p->>'template_id')::uuid)
    on conflict (n) do update set name = excluded.name, opens_at = excluded.opens_at, closes_at = excluded.closes_at, fields = excluded.fields, disqualify_late = excluded.disqualify_late, template_id = excluded.template_id;
  if v_n = 0 then update app.event set round0_opens_at = v_opens; end if;
  if was is null then
    insert into app.entries (team_id, round_n) select team_id, v_n from app.entries where round_n = v_n - 1 and state = 'qualified' on conflict do nothing;
  end if;
  -- A later deadline, or a kinder rule, lets back in the teams that were out only for missing it.
  if v_closes > now() or not coalesce((p->>'disqualify_late')::boolean, false) then update app.entries set state = 'active' where round_n = v_n and state = 'disqualified'; end if;
  select to_jsonb(r) into now_is from app.rounds r where n = v_n;
  if was is distinct from now_is then perform app.write_log(case when was is null then 'round.added' else 'round.changed' end, now_is->>'name', jsonb_build_object('from', was, 'to', now_is)); end if;
  return jsonb_build_object('n', v_n);
end $$;

create function app.save_rubric(p_round int, p_criteria jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c jsonb; was jsonb; v_name text;
begin
  perform app.require_admin();
  select name into v_name from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.scores where round_n = p_round) then raise exception 'rubric_in_use'; end if;
  if jsonb_typeof(p_criteria) is distinct from 'array' or jsonb_array_length(p_criteria) not between 1 and 12 then raise exception 'bad_rubric'; end if;
  for c in select * from jsonb_array_elements(p_criteria) loop
    if coalesce(c->>'key', '') !~ '^[a-z0-9]{1,20}$' or length(btrim(coalesce(c->>'name', ''))) not between 1 and 100 or jsonb_typeof(c->'max') is distinct from 'number' or (c->>'max')::numeric not between 1 and 100 or (c->>'max')::numeric % 1 <> 0 then raise exception 'bad_rubric'; end if;
  end loop;
  if (select count(distinct x->>'key') from jsonb_array_elements(p_criteria) x) <> jsonb_array_length(p_criteria) then raise exception 'bad_rubric'; end if;
  select criteria into was from app.rubrics where round_n = p_round;
  insert into app.rubrics values (p_round, p_criteria) on conflict (round_n) do update set criteria = excluded.criteria;
  perform app.write_log('rubric.saved', v_name, jsonb_build_object('from', was, 'to', p_criteria));
  return null;
end $$;

-- Applies "missing the deadline disqualifies". The server runs it every minute; running it more often changes nothing.
create function app.apply_deadlines() returns int language plpgsql security definer set search_path = '' as $$
declare r app.rounds; n_out int; total int := 0;
begin
  for r in select * from app.rounds where disqualify_late and closes_at <= now() and published_at is null loop
    update app.entries e set state = 'disqualified' where e.round_n = r.n and e.state = 'active' and not exists (select from app.submissions s where s.round_n = e.round_n and s.team_id = e.team_id);
    get diagnostics n_out = row_count;
    if n_out > 0 then perform app.write_log('round.late', r.name, jsonb_build_object('teams', n_out)); total := total + n_out; end if;
  end loop;
  return total;
end $$;
