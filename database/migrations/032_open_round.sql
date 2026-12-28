-- Marks entry opens for one round at a time, and only once every earlier round is published. Once teams have been shared
-- out, a team that submits joins a panel by itself. Admins can enter and change marks until they are frozen.
alter table app.rounds add column auto_panels boolean not null default false;
alter table app.scores add column admin_at timestamptz; -- when an admin last entered these marks for the judge
create unique index one_round_open on app.rounds (marks_open) where marks_open;

create or replace function app.set_marks_open(p_round int, p_open boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_before text;
begin
  perform app.require_admin();
  lock table app.rounds in share row exclusive mode;
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if p_open then
    if r.published_at is not null then raise exception 'already_published'; end if;
    if exists (select from app.rounds where marks_open and n <> p_round) then raise exception 'other_round_open'; end if;
    select name into v_before from app.rounds where n < p_round and published_at is null order by n limit 1;
    if v_before is not null then raise exception 'publish_first' using detail = v_before; end if;
    if not exists (select from app.rubrics where round_n = p_round) then raise exception 'rubric_first'; end if;
  end if;
  if r.marks_open = p_open then return null; end if;
  update app.rounds set marks_open = p_open where n = p_round;
  if p_open and r.submitted_only then perform app.distribute(p_round); end if;
  perform app.write_log(case when p_open then 'marks.opened' else 'marks.closed' end, r.name, '{}');
  return null;
end $$;

-- As before. Sharing out also means that teams which submit later join a panel by themselves.
create or replace function app.distribute(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e record; v uuid; done int := 0; left_out int := 0; v_only boolean; waiting int := 0; v_apart boolean; apart int := 0;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
  update app.rounds set auto_panels = true where n = p_round and not auto_panels;
  select submitted_only, coalesce((deck_check->>'no_panel')::boolean, false) into v_only, v_apart from app.rounds where n = p_round;
  for e in select x.team_id, s.track_id, exists (select from app.submissions b where b.round_n = p_round and b.team_id = x.team_id) as sent, exists (select from app.submissions b where b.round_n = p_round and b.team_id = x.team_id and b.deck = 'wrong') as wrong from app.entries x join app.teams t on t.id = x.team_id join app.statements s on s.id = t.statement_id
    where x.round_n = p_round and x.state = 'active' and t.deleted_at is null and not exists (select from app.allotments a where a.round_n = p_round and a.team_id = x.team_id) order by t.created_at, t.id loop
    if v_only and not e.sent then waiting := waiting + 1; continue; end if;
    if v_apart and e.wrong then apart := apart + 1; continue; end if;
    select p.id into v from app.panels p where p.round_n = p_round and p.track_id = e.track_id order by (select count(*) from app.allotments a where a.panel_id = p.id), p.name limit 1;
    if v is null then left_out := left_out + 1; continue; end if;
    insert into app.allotments (round_n, team_id, panel_id, position) values (p_round, e.team_id, v, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = v));
    done := done + 1;
  end loop;
  if done > 0 then perform app.write_log('panels.distributed', 'Round ' || p_round, jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting, 'unmatched', apart)); end if;
  return jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting, 'unmatched', apart);
end $$;

-- As before, and also before marks entry opens, once teams have been shared out.
create or replace function app.place_late_team() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_track uuid; v_name text; p record;
begin
  if not exists (select from app.rounds where n = new.round_n and (marks_open or auto_panels) and submitted_only and not (new.deck is not distinct from 'wrong' and coalesce((deck_check->>'no_panel')::boolean, false))) then return null; end if;
  -- Sending again places a team only if it was left out for not matching, not if an admin took it off.
  if tg_op = 'UPDATE' then
    if not (old.deck is not distinct from 'wrong' and new.deck is distinct from 'wrong' and exists (select from app.rounds where n = new.round_n and (deck_check->>'no_panel')::boolean)) then return null; end if;
  end if;
  lock table app.allotments in share row exclusive mode;
  if exists (select from app.allotments where round_n = new.round_n and team_id = new.team_id) then return null; end if;
  select s.track_id, t.name into v_track, v_name from app.teams t join app.statements s on s.id = t.statement_id where t.id = new.team_id and t.deleted_at is null;
  select x.id, x.name into p from app.panels x where x.round_n = new.round_n and x.track_id = v_track order by (select count(*) from app.allotments a where a.panel_id = x.id), x.name limit 1;
  if p.id is null then return null; end if; -- no panel for its track yet, so it waits in the first list
  insert into app.allotments (round_n, team_id, panel_id, position) values (new.round_n, new.team_id, p.id, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = p.id));
  perform app.write_log('panel.joined', v_name, jsonb_build_object('round', new.round_n, 'to', p.name));
  return null;
end $$;

-- The switch on the Panels page. On: only teams that have submitted are on panels, now and as they submit.
create function app.set_auto_panels(p_round int, p_on boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_off int := 0; v jsonb := '{"teams": 0}';
begin
  perform app.require_admin();
  if p_on is null then raise exception 'bad_content'; end if;
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  update app.rounds set submitted_only = p_on, auto_panels = p_on where n = p_round;
  if p_on then
    delete from app.allotments a where a.round_n = p_round and not exists (select from app.submissions b where b.round_n = p_round and b.team_id = a.team_id) and not exists (select from app.scores c where c.round_n = p_round and c.team_id = a.team_id);
    get diagnostics v_off = row_count;
    v := app.distribute(p_round);
  end if;
  if r.submitted_only <> p_on or r.auto_panels <> p_on then perform app.write_log('panels.auto', r.name, jsonb_build_object('on', p_on, 'taken_off', v_off)); end if;
  return v || jsonb_build_object('taken_off', v_off);
end $$;

-- A new panel, or one that moves to another track, takes the teams that were waiting for it.
create function app.fill_panel() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select from app.rounds where n = new.round_n and submitted_only and (marks_open or auto_panels) and published_at is null) then perform app.distribute(new.round_n); end if;
  return null;
end $$;
create trigger fill_panel after insert or update of track_id on app.panels for each row execute function app.fill_panel();

-- Marks an admin enters for a judge of the team's panel, while marks entry is open and until that judge has frozen
-- them. Every change is in the log. It has no 'key' there, because only frozen marks are checked against the log.
create function app.enter_score(p_round int, p_team uuid, p_judge uuid, p_marks jsonb, p_comment text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a app.allotments; s app.scores; v_total numeric; v_comment text := btrim(coalesce(p_comment, '')); v_done boolean := false;
begin
  perform app.require_admin();
  perform 1 from app.rounds where n = p_round and marks_open for share;
  if not found then raise exception 'marks_closed'; end if;
  select x.* into a from app.allotments x join app.panel_judges j on j.panel_id = x.panel_id join app.teams t on t.id = x.team_id
    where x.round_n = p_round and x.team_id = p_team and j.judge_id = p_judge and t.deleted_at is null for update of x;
  if not found then raise exception 'not_on_panel'; end if;
  select * into s from app.scores where round_n = p_round and team_id = p_team and judge_id = p_judge;
  if s.frozen_at is not null then raise exception 'frozen'; end if;
  v_total := app.add_up(p_round, p_marks, false);
  insert into app.scores (round_n, team_id, judge_id, marks, total, comment, saved_at, admin_at) values (p_round, p_team, p_judge, p_marks, v_total, v_comment, now(), now())
    on conflict (round_n, team_id, judge_id) do update set marks = excluded.marks, total = excluded.total, comment = excluded.comment, saved_at = excluded.saved_at, admin_at = excluded.admin_at;
  if a.done_at is null then
    v_done := not exists (select from app.panel_judges j where j.panel_id = a.panel_id and not exists (select from app.scores c where c.round_n = p_round and c.team_id = p_team and c.judge_id = j.judge_id and c.saved_at is not null));
    if v_done then update app.allotments set done_at = now() where round_n = p_round and team_id = p_team; end if;
  end if;
  perform app.write_log('score.entered', (select name from app.teams where id = p_team), jsonb_build_object('round', p_round, 'judge', (select email from app.users where id = p_judge), 'marks', p_marks, 'total', v_total, 'comment', v_comment,
    'from', case when s.team_id is not null then jsonb_build_object('marks', s.marks, 'total', s.total, 'comment', s.comment) end));
  return jsonb_build_object('done', v_done);
end $$;

-- As before, with the team code, once it can no longer be used to join the team, and whether an admin entered the marks.
create or replace function app.judge_view() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r app.rounds; p app.panels;
begin
  if app.my_role() is distinct from 'judge' then raise exception 'forbidden'; end if;
  select * into r from app.rounds where marks_open order by n desc limit 1;
  if not found then return jsonb_build_object('round', null); end if;
  select x.* into p from app.panels x join app.panel_judges j on j.panel_id = x.id where j.judge_id = app.me() and j.round_n = r.n;
  if not found then return jsonb_build_object('round', r.name, 'panel', null); end if;
  return jsonb_build_object('round', r.name, 'n', r.n, 'fields', r.fields, 'panel', p.name, 'room', p.room, 'track', (select name from app.tracks where id = p.track_id),
    'criteria', (select criteria from app.rubrics where round_n = r.n),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'code', case when app.team_locked(t) then t.code end, 'done', a.done_at is not null, 'statement', s.code || ' ' || s.title,
        'members', (select jsonb_agg(app.clean(u.name) order by u.id <> t.lead_id, u.name) from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
        'idea', (select b.description from app.submissions b where b.team_id = t.id and b.round_n = 0),
        'description', case when r.n > 0 then (select b.description from app.submissions b where b.team_id = t.id and b.round_n = r.n) end,
        'links', coalesce((select b.links from app.submissions b where b.team_id = t.id and b.round_n = r.n), '{}'),
        'sent', (select coalesce(jsonb_agg(jsonb_build_object('n', b.round_n, 'round', q.name, 'fields', q.fields, 'description', b.description, 'links', b.links, 'at', b.at, 'wrong', b.deck is not distinct from 'wrong') order by b.round_n desc), '[]') from app.submissions b join app.rounds q on q.n = b.round_n where b.team_id = t.id and b.round_n <= r.n),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('round', q.name, 'text', c.comment) order by c.round_n), '[]') from app.scores c join app.rounds q on q.n = c.round_n where c.team_id = t.id and c.round_n < r.n and c.frozen_at is not null and c.comment <> ''),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'saved', c.saved_at is not null, 'frozen', c.frozen_at is not null, 'admin_at', c.admin_at) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;

revoke all on function app.set_auto_panels(int, boolean), app.fill_panel(), app.enter_score(int, uuid, uuid, jsonb, text) from public;
grant execute on function app.set_auto_panels(int, boolean), app.enter_score(int, uuid, uuid, jsonb, text) to yantra_api;
