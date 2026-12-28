-- Panels, marks, the correction password, qualifying, results and winners.

create table app.panels (
  id       uuid primary key default gen_random_uuid(),
  round_n  int not null references app.rounds,
  track_id uuid not null references app.tracks,
  name     text not null check (length(name) between 1 and 40),
  room     text not null default '' check (length(room) <= 60),
  unique (round_n, name),
  unique (id, round_n)
);
create index on app.panels (track_id);

create table app.panel_judges (
  panel_id uuid not null,
  round_n  int not null,
  judge_id uuid not null references app.users,
  primary key (round_n, judge_id),  -- one panel per judge in a round
  foreign key (panel_id, round_n) references app.panels (id, round_n) on delete cascade
);
create index on app.panel_judges (panel_id);
create index on app.panel_judges (judge_id);

create table app.allotments (
  round_n  int not null,
  team_id  uuid not null,
  panel_id uuid not null,
  position int not null,
  done_at  timestamptz,  -- when every judge of the panel had frozen their marks
  primary key (round_n, team_id),
  foreign key (round_n, team_id) references app.entries on delete cascade,
  foreign key (panel_id, round_n) references app.panels (id, round_n)
);
create index on app.allotments (panel_id, position);
create index on app.allotments (team_id);

create table app.scores (
  round_n   int not null,
  team_id   uuid not null references app.teams,
  judge_id  uuid not null references app.users,
  marks     jsonb not null,
  total     numeric(6,2) not null,
  comment   text not null default '' check (length(comment) <= 1000),
  frozen_at timestamptz,
  earlier   jsonb not null default '[]',  -- marks before each correction, with who and when
  primary key (round_n, team_id, judge_id)
);
create index on app.scores (team_id);
create index on app.scores (judge_id);

create table app.winners (
  id       uuid primary key default gen_random_uuid(),
  track_id uuid references app.tracks,  -- empty for the overall winners
  rank     int not null check (rank between 1 and 50),
  title    text not null check (length(title) between 1 and 60),
  team_id  uuid not null references app.teams
);
create unique index one_team_per_rank on app.winners (coalesce(track_id, '00000000-0000-0000-0000-000000000000'), rank);
create unique index one_rank_per_team on app.winners (coalesce(track_id, '00000000-0000-0000-0000-000000000000'), team_id);
create index on app.winners (team_id);
alter table app.event add column winners_released_at timestamptz;

-- The password for corrections and deletions, and its emailed codes. Nobody can read this table.
create table app.vault (
  id             boolean primary key default true check (id),
  password_hash  text,
  recovery_email text,
  code_hash      text,
  code_for       text,
  code_expires   timestamptz,
  code_tries     int not null default 0
);
insert into app.vault default values;
alter table app.vault enable row level security;

do $$ declare t text; begin
  foreach t in array array['panels', 'panel_judges', 'allotments', 'scores', 'winners'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('create policy admin_reads_all on app.%I for select to yantra_api using ((select app.my_role()) = ''admin'')', t);
    execute format('grant select on app.%I to yantra_api', t);
  end loop;
end $$;
create index audit_key on app.audit_log ((detail->>'key'), id) where detail ? 'key';

-- ---------------------------------------------------------------- the password and emailed codes

create function app.vault_state() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_admin();
  return (select jsonb_build_object('password', password_hash is not null, 'recovery_email', regexp_replace(recovery_email, '^(.).*(@.*)$', '\1***\2')) from app.vault);
end $$;

-- The first time only. The email can never be changed afterwards.
create function app.set_vault(p_email text, p_password text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v app.vault;
begin
  perform app.require_admin();
  select * into v from app.vault for update;
  if v.recovery_email is not null then raise exception 'vault_set'; end if;
  if lower(btrim(p_email)) !~ '^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$' then raise exception 'bad_email'; end if;
  if length(p_password) not between 10 and 72 then raise exception 'weak_password'; end if;
  update app.vault set recovery_email = lower(btrim(p_email)), password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10));
  perform app.write_log('password.set', 'Correction password', '{}');
  return null;
end $$;

-- Keeps a hash of a code the server made and returns where to send it.
create function app.store_code(p_code text, p_for text) returns text language plpgsql security definer set search_path = '' as $$
declare v app.vault;
begin
  perform app.require_admin();
  if p_for not in ('reset', 'delete') then raise exception 'bad_content'; end if;
  select * into v from app.vault for update;
  if v.recovery_email is null then raise exception 'vault_empty'; end if;
  update app.vault set code_hash = extensions.crypt(p_code, extensions.gen_salt('bf', 8)), code_for = p_for, code_expires = now() + interval '10 minutes', code_tries = 0;
  perform app.write_log('code.sent', case p_for when 'reset' then 'To reset the correction password' else 'To delete a team' end, '{}');
  return v.recovery_email;
end $$;

-- Returns null when the secret is right, else why not. It must not raise, or the count of tries would be undone.
create function app.check_code(p_code text, p_for text) returns text language plpgsql security definer set search_path = '' as $$
declare v app.vault;
begin
  select * into v from app.vault for update;
  if v.code_hash is null or v.code_for is distinct from p_for or v.code_expires < now() or v.code_tries >= 5 then return 'code_expired'; end if;
  if extensions.crypt(coalesce(p_code, ''), v.code_hash) <> v.code_hash then update app.vault set code_tries = code_tries + 1; return 'wrong_code'; end if;
  update app.vault set code_hash = null;
  return null;
end $$;
create function app.check_password(p_password text) returns text language plpgsql stable security definer set search_path = '' as $$
declare v app.vault;
begin
  select * into v from app.vault;
  if v.password_hash is null then return 'vault_empty'; end if;
  return case when extensions.crypt(coalesce(p_password, ''), v.password_hash) = v.password_hash then null else 'wrong_password' end;
end $$;

create function app.reset_password(p_code text, p_password text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text;
begin
  perform app.require_admin();
  if length(p_password) not between 10 and 72 then raise exception 'weak_password'; end if;
  e := app.check_code(p_code, 'reset');
  if e is not null then return jsonb_build_object('error', e); end if;
  update app.vault set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10));
  perform app.write_log('password.reset', 'Correction password', '{}');
  return null;
end $$;

-- ---------------------------------------------------------------- deleting and restoring a team

create function app.delete_team(p_team uuid, p_password text, p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams; e text;
begin
  perform app.require_admin();
  select * into t from app.teams where id = p_team and deleted_at is null for update;
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.winners where team_id = t.id) then raise exception 'team_won'; end if;
  e := case when coalesce(p_code, '') <> '' then app.check_code(p_code, 'delete') else app.check_password(p_password) end;
  if e is not null then return jsonb_build_object('error', e); end if;
  update app.teams set deleted_at = now(), deleted_members = array(select user_id from app.members where team_id = t.id) where id = t.id;
  delete from app.members where team_id = t.id;
  perform app.write_log('team.deleted', t.name, jsonb_build_object('team', t.id));
  return null;
end $$;

create function app.restore_team(p_team uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams;
begin
  perform app.require_admin();
  select * into t from app.teams where id = p_team and deleted_at is not null for update;
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.teams where name = t.name and deleted_at is null) then raise exception 'team_name_taken'; end if;
  if exists (select from app.members where user_id = any (t.deleted_members)) then raise exception 'members_moved'; end if;
  update app.teams set deleted_at = null, deleted_members = null where id = t.id;
  insert into app.members (user_id, team_id) select x, t.id from unnest(t.deleted_members) x;
  perform app.write_log('team.restored', t.name, jsonb_build_object('team', t.id));
  return null;
end $$;

-- ---------------------------------------------------------------- panels

create function app.save_panel(p_panel uuid, p_round int, p_track uuid, p_name text, p_room text, p_judges uuid[]) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid := coalesce(p_panel, gen_random_uuid()); p app.panels;
begin
  perform app.require_admin();
  if (select count(*) from app.users where id = any (p_judges) and role = 'judge' and blocked_at is null) <> cardinality(p_judges) then raise exception 'not_a_judge'; end if;
  if p_panel is null then
    insert into app.panels values (v_id, p_round, p_track, btrim(p_name), btrim(coalesce(p_room, '')));
  else
    select * into p from app.panels where id = p_panel for update;
    if not found then raise exception 'not_found'; end if;
    -- Marks already given must keep the judges and the track they were given under.
    if exists (select from app.allotments a join app.scores s on s.round_n = a.round_n and s.team_id = a.team_id where a.panel_id = v_id)
      and (p.track_id <> p_track or exists (select from app.panel_judges where panel_id = v_id and judge_id <> all (p_judges)) or exists (select from unnest(p_judges) j where j not in (select judge_id from app.panel_judges where panel_id = v_id))) then raise exception 'panel_started'; end if;
    if p.track_id <> p_track and exists (select from app.allotments where panel_id = v_id) then raise exception 'panel_has_teams'; end if;
    update app.panels set track_id = p_track, name = btrim(p_name), room = btrim(coalesce(p_room, '')) where id = v_id;
  end if;
  delete from app.panel_judges where panel_id = v_id and judge_id <> all (p_judges);
  insert into app.panel_judges (panel_id, round_n, judge_id) select v_id, (select round_n from app.panels where id = v_id), j from unnest(p_judges) j
    where j not in (select judge_id from app.panel_judges where panel_id = v_id);
  perform app.write_log('panel.saved', btrim(p_name), jsonb_build_object('round', p_round, 'judges', (select coalesce(jsonb_agg(email), '[]') from app.users where id = any (p_judges))));
  return null;
exception
  when unique_violation then if sqlerrm like '%panel_judges%' then raise exception 'judge_busy'; else raise exception 'already_used'; end if;
end $$;

create function app.delete_panel(p_panel uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare p app.panels;
begin
  perform app.require_admin();
  select * into p from app.panels where id = p_panel for update;
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.allotments a join app.scores s on s.round_n = a.round_n and s.team_id = a.team_id where a.panel_id = p.id) then raise exception 'panel_started'; end if;
  delete from app.allotments where panel_id = p.id;
  delete from app.panels where id = p.id;
  perform app.write_log('panel.deleted', p.name, jsonb_build_object('round', p.round_n));
  return null;
end $$;

-- Gives every team without a panel to the panel of its track that has the fewest teams.
create function app.distribute(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e record; v uuid; done int := 0; left_out int := 0;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
  for e in select x.team_id, s.track_id from app.entries x join app.teams t on t.id = x.team_id join app.statements s on s.id = t.statement_id
    where x.round_n = p_round and x.state = 'active' and t.deleted_at is null and not exists (select from app.allotments a where a.round_n = p_round and a.team_id = x.team_id) order by t.created_at, t.id loop
    select p.id into v from app.panels p where p.round_n = p_round and p.track_id = e.track_id order by (select count(*) from app.allotments a where a.panel_id = p.id), p.name limit 1;
    if v is null then left_out := left_out + 1; continue; end if;
    insert into app.allotments (round_n, team_id, panel_id, position) values (p_round, e.team_id, v, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = v));
    done := done + 1;
  end loop;
  perform app.write_log('panels.distributed', 'Round ' || p_round, jsonb_build_object('teams', done, 'without_panel', left_out));
  return jsonb_build_object('teams', done, 'without_panel', left_out);
end $$;

-- Puts a team at a place in a panel's queue, or takes it out of every panel.
create function app.move_team(p_round int, p_team uuid, p_panel uuid, p_before uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text; v_panel text; ids uuid[]; at int;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
  select t.name into v_name from app.teams t join app.entries e on e.team_id = t.id and e.round_n = p_round where t.id = p_team and t.deleted_at is null and e.state = 'active';
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.scores where round_n = p_round and team_id = p_team) and p_panel is distinct from (select panel_id from app.allotments where round_n = p_round and team_id = p_team) then raise exception 'team_marked'; end if;
  if p_panel is null then
    delete from app.allotments where round_n = p_round and team_id = p_team;
  else
    select name into v_panel from app.panels where id = p_panel and round_n = p_round;
    if not found then raise exception 'not_found'; end if;
    ids := array(select team_id from app.allotments where panel_id = p_panel and team_id <> p_team order by position);
    at := coalesce(array_position(ids, p_before), cardinality(ids) + 1);
    ids := ids[1:at - 1] || p_team || ids[at:];
    insert into app.allotments (round_n, team_id, panel_id, position) values (p_round, p_team, p_panel, at) on conflict (round_n, team_id) do update set panel_id = excluded.panel_id;
    update app.allotments a set position = o.n from unnest(ids) with ordinality o(id, n) where a.round_n = p_round and a.team_id = o.id and a.position <> o.n;
  end if;
  perform app.write_log('team.moved', v_name, jsonb_build_object('round', p_round, 'to', coalesce(v_panel, 'no panel')));
  return null;
end $$;

-- ---------------------------------------------------------------- marks

create function app.set_marks_open(p_round int, p_open boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds;
begin
  perform app.require_admin();
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if p_open then
    if r.published_at is not null then raise exception 'already_published'; end if;
    if not exists (select from app.rubrics where round_n = p_round) then raise exception 'rubric_first'; end if;
    if exists (select from app.rounds where marks_open and n <> p_round) then raise exception 'other_round_open'; end if;
  end if;
  if r.marks_open = p_open then return null; end if;
  update app.rounds set marks_open = p_open where n = p_round;
  perform app.write_log(case when p_open then 'marks.opened' else 'marks.closed' end, r.name, '{}');
  return null;
end $$;

-- Everything a judge needs for the whole session in one answer, so moving to the next team needs no waiting.
create function app.judge_view() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r app.rounds; p app.panels;
begin
  if app.my_role() is distinct from 'judge' then raise exception 'forbidden'; end if;
  select * into r from app.rounds where marks_open order by n desc limit 1;
  if not found then return jsonb_build_object('round', null); end if;
  select x.* into p from app.panels x join app.panel_judges j on j.panel_id = x.id where j.judge_id = app.me() and j.round_n = r.n;
  if not found then return jsonb_build_object('round', r.name, 'panel', null); end if;
  return jsonb_build_object('round', r.name, 'n', r.n, 'fields', r.fields, 'panel', p.name, 'room', p.room, 'track', (select name from app.tracks where id = p.track_id),
    'criteria', (select criteria from app.rubrics where round_n = r.n),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'done', a.done_at is not null, 'statement', s.code || ' ' || s.title,
        'members', (select jsonb_agg(app.clean(u.name) order by u.id <> t.lead_id, u.name) from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
        'idea', (select b.description from app.submissions b where b.team_id = t.id and b.round_n = 0),
        'description', case when r.n > 0 then (select b.description from app.submissions b where b.team_id = t.id and b.round_n = r.n) end,
        'links', coalesce((select b.links from app.submissions b where b.team_id = t.id and b.round_n = r.n), '{}'),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('round', q.name, 'text', c.comment) order by c.round_n), '[]') from app.scores c join app.rounds q on q.n = c.round_n where c.team_id = t.id and c.round_n < r.n and c.frozen_at is not null and c.comment <> ''),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'frozen', c.frozen_at is not null) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;

-- Checks marks against the rubric. All must be present unless they are a draft. Returns the total.
create function app.add_up(p_round int, p_marks jsonb, p_draft boolean) returns numeric language plpgsql stable security definer set search_path = '' as $$
declare c jsonb; v numeric; total numeric := 0; seen int := 0; list jsonb;
begin
  select criteria into list from app.rubrics where round_n = p_round;
  if list is null or jsonb_typeof(p_marks) is distinct from 'object' then raise exception 'bad_marks'; end if;
  for c in select * from jsonb_array_elements(list) loop
    if p_marks ? (c->>'key') then
      if jsonb_typeof(p_marks->(c->>'key')) <> 'number' then raise exception 'bad_marks'; end if;
      v := (p_marks->>(c->>'key'))::numeric;
      if v < 0 or v > (c->>'max')::numeric or v * 2 % 1 <> 0 then raise exception 'bad_marks'; end if;
      total := total + v; seen := seen + 1;
    elsif not p_draft then raise exception 'marks_missing'; end if;
  end loop;
  if seen <> (select count(*) from jsonb_object_keys(p_marks)) then raise exception 'bad_marks'; end if;
  return total;
end $$;

create function app.score_key(p_round int, p_team uuid, p_judge uuid) returns text language sql immutable set search_path = '' as
$$ select 'score:' || p_round || ':' || p_team || ':' || p_judge $$;

create function app.save_score(p_team uuid, p_marks jsonb, p_comment text, p_freeze boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a app.allotments; v_total numeric; v_round int; s app.scores; v_done boolean := false;
begin
  if app.my_role() is distinct from 'judge' then raise exception 'forbidden'; end if;
  -- Holding the round stops an admin closing it halfway through.
  select n into v_round from app.rounds where marks_open order by n desc limit 1 for share;
  if not found then raise exception 'marks_closed'; end if;
  select x.* into a from app.allotments x join app.panel_judges j on j.panel_id = x.panel_id join app.teams t on t.id = x.team_id
    where x.round_n = v_round and x.team_id = p_team and j.judge_id = app.me() and t.deleted_at is null for update of x;
  if not found then raise exception 'not_your_team'; end if;
  select * into s from app.scores where round_n = v_round and team_id = p_team and judge_id = app.me();
  if s.frozen_at is not null then raise exception 'frozen'; end if;
  v_total := app.add_up(v_round, p_marks, not coalesce(p_freeze, false));
  insert into app.scores (round_n, team_id, judge_id, marks, total, comment, frozen_at) values (v_round, p_team, app.me(), p_marks, v_total, btrim(coalesce(p_comment, '')), case when p_freeze then now() end)
    on conflict (round_n, team_id, judge_id) do update set marks = excluded.marks, total = excluded.total, comment = excluded.comment, frozen_at = excluded.frozen_at;
  if p_freeze then
    perform app.write_log('score.frozen', (select name from app.teams where id = p_team), jsonb_build_object('key', app.score_key(v_round, p_team, app.me()), 'round', v_round, 'marks', p_marks, 'total', v_total));
    v_done := not exists (select from app.panel_judges j where j.panel_id = a.panel_id and not exists (select from app.scores c where c.round_n = v_round and c.team_id = p_team and c.judge_id = j.judge_id and c.frozen_at is not null));
    if v_done then update app.allotments set done_at = now() where round_n = v_round and team_id = p_team; end if;
  end if;
  return jsonb_build_object('done', v_done);
end $$;

-- Frozen marks change only with the password. The marks before stay beside the new ones and in the log.
create function app.correct_score(p_round int, p_team uuid, p_judge uuid, p_marks jsonb, p_comment text, p_password text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare s app.scores; v_total numeric; e text; v_role text := app.my_role();
begin
  if v_role is null or not (v_role = 'admin' or (v_role = 'judge' and p_judge = app.me())) then raise exception 'forbidden'; end if;
  if v_role = 'judge' and not exists (select from app.rounds where n = p_round and marks_open) then raise exception 'marks_closed'; end if;
  select * into s from app.scores where round_n = p_round and team_id = p_team and judge_id = p_judge and frozen_at is not null for update;
  if not found then raise exception 'not_found'; end if;
  v_total := app.add_up(p_round, p_marks, false);
  e := app.check_password(p_password);
  if e is not null then return jsonb_build_object('error', e); end if;
  update app.scores set marks = p_marks, total = v_total, comment = btrim(coalesce(p_comment, '')),
    earlier = earlier || jsonb_build_object('marks', s.marks, 'total', s.total, 'comment', s.comment, 'changed_at', now(), 'changed_by', (select email from app.users where id = app.me()))
    where round_n = p_round and team_id = p_team and judge_id = p_judge;
  perform app.write_log('score.corrected', (select name from app.teams where id = p_team), jsonb_build_object('key', app.score_key(p_round, p_team, p_judge), 'round', p_round, 'marks', p_marks, 'total', v_total, 'from', jsonb_build_object('marks', s.marks, 'total', s.total)));
  return null;
end $$;

-- ---------------------------------------------------------------- the live display: names, panels and rooms, never marks

create function app.display_view() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r app.rounds;
begin
  if app.my_role() is null or app.my_role() not in ('display', 'admin') then raise exception 'forbidden'; end if;
  select * into r from app.rounds where marks_open order by n desc limit 1;
  if not found then return jsonb_build_object('round', null, 'panels', '[]'::jsonb); end if;
  return jsonb_build_object('round', r.name, 'panels', (select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'room', p.room, 'track', k.name,
      'total', (select count(*) from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = p.id and t.deleted_at is null),
      'done', (select count(*) from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = p.id and a.done_at is not null and t.deleted_at is null),
      'last', (select t.name from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = p.id and a.done_at is not null and t.deleted_at is null order by a.done_at desc limit 1),
      'queue', (select coalesce(jsonb_agg(q.name order by q.position), '[]') from (select t.name, a.position from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = p.id and a.done_at is null and t.deleted_at is null order by a.position limit 5) q)
    ) order by k.position, k.name, p.name), '[]') from app.panels p join app.tracks k on k.id = p.track_id where p.round_n = r.n));
end $$;

-- ---------------------------------------------------------------- qualifying and results

create function app.log_qualifiers(p_round int, p_action text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.write_log(p_action, (select name from app.rounds where n = p_round), jsonb_build_object('key', 'qualifiers:' || p_round, 'round', p_round, 'teams', app.qualifiers(p_round)));
end $$;
create function app.qualifiers(p_round int) returns jsonb language sql stable security definer set search_path = '' as
$$ select coalesce(jsonb_agg(team_id order by team_id), '[]') from app.entries where round_n = p_round and state = 'qualified' $$;

create function app.set_qualified(p_round int, p_teams uuid[], p_yes boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_count int;
begin
  perform app.require_admin();
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if p_yes then
    update app.entries e set state = 'qualified' from app.teams t where t.id = e.team_id and t.deleted_at is null and e.round_n = p_round and e.team_id = any (p_teams) and e.state <> 'qualified';
    get diagnostics v_count = row_count;
    update app.teams set locked_at = coalesce(locked_at, now()) where id = any (p_teams) and locked_at is null;
    insert into app.entries (team_id, round_n) select team_id, p_round + 1 from app.entries where round_n = p_round and state = 'qualified' and exists (select from app.rounds where n = p_round + 1) on conflict do nothing;
  else
    if exists (select from app.submissions where round_n = p_round + 1 and team_id = any (p_teams)) or exists (select from app.scores where round_n = p_round + 1 and team_id = any (p_teams)) then raise exception 'team_moved_on'; end if;
    delete from app.entries where round_n = p_round + 1 and team_id = any (p_teams) and exists (select from app.entries q where q.round_n = p_round and q.team_id = entries.team_id and q.state = 'qualified');
    update app.entries set state = case when r.published_at is null then 'active' else 'not_qualified' end where round_n = p_round and team_id = any (p_teams) and state = 'qualified';
    get diagnostics v_count = row_count;
  end if;
  if v_count > 0 then perform app.log_qualifiers(p_round, 'round.qualifiers'); end if;
  return jsonb_build_object('changed', v_count);
end $$;

create function app.publish_round(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds;
begin
  perform app.require_admin();
  perform app.apply_deadlines();
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if r.closes_at is null or r.closes_at > now() then raise exception 'round_still_open'; end if;
  update app.entries set state = 'not_qualified' where round_n = p_round and state = 'active';
  update app.rounds set published_at = now() where n = p_round;
  perform app.log_qualifiers(p_round, 'round.published');
  return null;
end $$;

create function app.winners_now() returns jsonb language sql stable security definer set search_path = '' as
$$ select coalesce(jsonb_agg(jsonb_build_object('track', track_id, 'rank', rank, 'title', title, 'team', team_id) order by track_id nulls first, rank), '[]') from app.winners $$;

-- Replaces the whole list.
create function app.save_winners(p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare w jsonb;
begin
  perform app.require_admin();
  perform 1 from app.event for update;
  if exists (select from app.event where winners_released_at is not null) then raise exception 'winners_released'; end if;
  if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p) > 200 then raise exception 'bad_content'; end if;
  delete from app.winners;
  for w in select * from jsonb_array_elements(p) loop
    if not exists (select from app.teams t join app.statements s on s.id = t.statement_id where t.id = (w->>'team')::uuid and t.deleted_at is null and (w->>'track' is null or s.track_id = (w->>'track')::uuid)) then raise exception 'bad_winner'; end if;
    insert into app.winners (track_id, rank, title, team_id) values ((w->>'track')::uuid, (w->>'rank')::int, btrim(w->>'title'), (w->>'team')::uuid);
  end loop;
  perform app.write_log('winners.saved', 'Winners', jsonb_build_object('key', 'winners', 'list', app.winners_now()));
  return null;
exception when unique_violation then raise exception 'winner_twice';
end $$;

create function app.release_winners(p_yes boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin();
  if p_yes and not exists (select from app.winners) then raise exception 'no_winners'; end if;
  update app.event set winners_released_at = case when p_yes then now() end;
  perform app.write_log(case when p_yes then 'winners.released' else 'winners.hidden' end, 'Winners', '{}');
  return null;
end $$;

-- What visitors may see of the winners.
create function app.public_winners() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('track', k.name, 'rank', w.rank, 'title', w.title, 'team', t.name) order by k.position nulls first, w.rank), '[]')
  from app.winners w join app.teams t on t.id = w.team_id left join app.tracks k on k.id = w.track_id where exists (select from app.event where winners_released_at is not null)
$$;

-- Compares marks, qualifiers and winners with their last sealed entry in the log. Anything changed
-- directly in the database no longer matches.
create function app.check_records() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare bad jsonb := '[]'; v_scores int; r record;
begin
  perform app.require_admin();
  select count(*) into v_scores from app.scores where frozen_at is not null;
  select coalesce(jsonb_agg('Marks of ' || coalesce(t.name, 'a team') || ' in round ' || s.round_n), '[]') into bad
    from app.scores s left join app.teams t on t.id = s.team_id
    left join lateral (select detail from app.audit_log l where l.detail ? 'key' and l.detail->>'key' = app.score_key(s.round_n, s.team_id, s.judge_id) order by id desc limit 1) l on true
    where s.frozen_at is not null and (l.detail is null or l.detail->'marks' <> s.marks or (l.detail->>'total')::numeric <> s.total);
  -- Marks that the log knows but the table has lost.
  if (select count(distinct detail->>'key') from app.audit_log where detail ? 'key' and detail->>'key' like 'score:%') > v_scores then bad := bad || '["Some frozen marks are missing"]'; end if;
  for r in select n, name from app.rounds loop
    if app.qualifiers(r.n) <> coalesce((select detail->'teams' from app.audit_log where detail ? 'key' and detail->>'key' = 'qualifiers:' || r.n order by id desc limit 1), '[]') then bad := bad || jsonb_build_array('Qualified teams of ' || r.name); end if;
  end loop;
  if app.winners_now() <> coalesce((select detail->'list' from app.audit_log where detail ? 'key' and detail->>'key' = 'winners' order by id desc limit 1), '[]') then bad := bad || '["Winners"]'; end if;
  return jsonb_build_object('scores', v_scores, 'problems', bad);
end $$;
