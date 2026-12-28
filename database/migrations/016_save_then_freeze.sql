-- Judges save each team's marks, which moves the hall screen on, and can change them until they freeze the whole round
-- at the end. saved_at is set while the saved marks are complete.
alter table app.scores add column saved_at timestamptz;
update app.scores set saved_at = frozen_at;

drop function app.save_score(uuid, jsonb, text, boolean);
create function app.save_score(p_team uuid, p_marks jsonb, p_comment text, p_save boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a app.allotments; v_total numeric; v_round int; s app.scores; v_full boolean; v_done boolean := false;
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
  v_total := app.add_up(v_round, p_marks, not coalesce(p_save, false));
  -- Marks typed after a save keep it, unless one has been cleared.
  v_full := p_save or (s.saved_at is not null and not exists (select from app.rubrics b, jsonb_array_elements(b.criteria) c where b.round_n = v_round and not p_marks ? (c->>'key')));
  insert into app.scores (round_n, team_id, judge_id, marks, total, comment, saved_at) values (v_round, p_team, app.me(), p_marks, v_total, btrim(coalesce(p_comment, '')), case when v_full then now() end)
    on conflict (round_n, team_id, judge_id) do update set marks = excluded.marks, total = excluded.total, comment = excluded.comment, saved_at = excluded.saved_at;
  -- The screen never goes back to a team, even if its marks are changed later.
  if p_save and a.done_at is null then
    v_done := not exists (select from app.panel_judges j where j.panel_id = a.panel_id and not exists (select from app.scores c where c.round_n = v_round and c.team_id = p_team and c.judge_id = j.judge_id and c.saved_at is not null));
    if v_done then update app.allotments set done_at = now() where round_n = v_round and team_id = p_team; end if;
  end if;
  return jsonb_build_object('done', v_done);
end $$;

-- Freezes all of a judge's marks for the round at once. Each goes into the sealed log.
create function app.freeze_marks() returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_panel uuid; v_left text; s record; n int := 0;
begin
  if app.my_role() is distinct from 'judge' then raise exception 'forbidden'; end if;
  select * into r from app.rounds where marks_open order by app.rounds.n desc limit 1 for share;
  if not found then raise exception 'marks_closed'; end if;
  select panel_id into v_panel from app.panel_judges where judge_id = app.me() and round_n = r.n;
  if not found then raise exception 'not_your_team'; end if;
  perform 1 from app.allotments where panel_id = v_panel order by team_id for update;
  select string_agg(t.name, ', ' order by a.position) into v_left from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = v_panel and t.deleted_at is null
    and not exists (select from app.scores c where c.round_n = r.n and c.team_id = a.team_id and c.judge_id = app.me() and c.saved_at is not null);
  if v_left is not null then raise exception 'save_first' using detail = v_left; end if;
  for s in update app.scores c set frozen_at = now() from app.allotments a, app.teams t where a.panel_id = v_panel and a.team_id = c.team_id and t.id = c.team_id and t.deleted_at is null
    and c.round_n = r.n and c.judge_id = app.me() and c.frozen_at is null returning c.*, t.name loop
    perform app.write_log('score.frozen', s.name, jsonb_build_object('key', app.score_key(r.n, s.team_id, app.me()), 'round', r.n, 'marks', s.marks, 'total', s.total));
    n := n + 1;
  end loop;
  return jsonb_build_object('teams', n);
end $$;

-- As before, and says which marks are saved.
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
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'done', a.done_at is not null, 'statement', s.code || ' ' || s.title,
        'members', (select jsonb_agg(app.clean(u.name) order by u.id <> t.lead_id, u.name) from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
        'idea', (select b.description from app.submissions b where b.team_id = t.id and b.round_n = 0),
        'description', case when r.n > 0 then (select b.description from app.submissions b where b.team_id = t.id and b.round_n = r.n) end,
        'links', coalesce((select b.links from app.submissions b where b.team_id = t.id and b.round_n = r.n), '{}'),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('round', q.name, 'text', c.comment) order by c.round_n), '[]') from app.scores c join app.rounds q on q.n = c.round_n where c.team_id = t.id and c.round_n < r.n and c.frozen_at is not null and c.comment <> ''),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'saved', c.saved_at is not null, 'frozen', c.frozen_at is not null) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;

revoke all on function app.save_score(uuid, jsonb, text, boolean), app.freeze_marks() from public;
grant execute on function app.save_score(uuid, jsonb, text, boolean), app.freeze_marks() to yantra_api;
