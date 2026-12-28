-- A round can give panels only the teams that have submitted. Judges see everything their teams have submitted so far.
alter table app.rounds add column submitted_only boolean not null default false;

-- As before, with the new setting. Turning it on takes teams that have not submitted off their panels, unless they
-- have been marked.
create or replace function app.save_round(p_n int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_n int := p_n; f jsonb; was jsonb; now_is jsonb; v_opens timestamptz := (p->>'opens_at')::timestamptz; v_closes timestamptz := (p->>'closes_at')::timestamptz; v_fields jsonb := coalesce(p->'fields', '[]'); v_only boolean; v_off int := 0;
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
  v_only := coalesce((p->>'submitted_only')::boolean, (was->>'submitted_only')::boolean, false);
  insert into app.rounds (n, name, opens_at, closes_at, fields, disqualify_late, template_id, submitted_only)
    values (v_n, btrim(p->>'name'), v_opens, v_closes, v_fields, coalesce((p->>'disqualify_late')::boolean, false), (p->>'template_id')::uuid, v_only)
    on conflict (n) do update set name = excluded.name, opens_at = excluded.opens_at, closes_at = excluded.closes_at, fields = excluded.fields, disqualify_late = excluded.disqualify_late, template_id = excluded.template_id, submitted_only = excluded.submitted_only;
  if v_n = 0 then update app.event set round0_opens_at = v_opens; end if;
  if was is null then
    insert into app.entries (team_id, round_n) select team_id, v_n from app.entries where round_n = v_n - 1 and state = 'qualified' on conflict do nothing;
  end if;
  -- A later deadline, or a kinder rule, lets back in the teams that were out only for missing it.
  if v_closes > now() or not coalesce((p->>'disqualify_late')::boolean, false) then update app.entries set state = 'active' where round_n = v_n and state = 'disqualified'; end if;
  if v_only then
    delete from app.allotments a where a.round_n = v_n and not exists (select from app.submissions b where b.round_n = v_n and b.team_id = a.team_id) and not exists (select from app.scores c where c.round_n = v_n and c.team_id = a.team_id);
    get diagnostics v_off = row_count;
    if v_off > 0 then perform app.write_log('panels.not_submitted', btrim(p->>'name'), jsonb_build_object('teams', v_off)); end if;
  end if;
  select to_jsonb(r) into now_is from app.rounds r where n = v_n;
  if was is distinct from now_is then perform app.write_log(case when was is null then 'round.added' else 'round.changed' end, now_is->>'name', jsonb_build_object('from', was, 'to', now_is)); end if;
  return jsonb_build_object('n', v_n, 'taken_off', v_off);
end $$;

-- As before, but it can pass over teams that have not submitted.
create or replace function app.distribute(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e record; v uuid; done int := 0; left_out int := 0; v_only boolean; waiting int := 0;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
  select submitted_only into v_only from app.rounds where n = p_round;
  for e in select x.team_id, s.track_id, exists (select from app.submissions b where b.round_n = p_round and b.team_id = x.team_id) as sent from app.entries x join app.teams t on t.id = x.team_id join app.statements s on s.id = t.statement_id
    where x.round_n = p_round and x.state = 'active' and t.deleted_at is null and not exists (select from app.allotments a where a.round_n = p_round and a.team_id = x.team_id) order by t.created_at, t.id loop
    if v_only and not e.sent then waiting := waiting + 1; continue; end if;
    select p.id into v from app.panels p where p.round_n = p_round and p.track_id = e.track_id order by (select count(*) from app.allotments a where a.panel_id = p.id), p.name limit 1;
    if v is null then left_out := left_out + 1; continue; end if;
    insert into app.allotments (round_n, team_id, panel_id, position) values (p_round, e.team_id, v, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = v));
    done := done + 1;
  end loop;
  perform app.write_log('panels.distributed', 'Round ' || p_round, jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting));
  return jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting);
end $$;

create or replace function app.move_team(p_round int, p_team uuid, p_panel uuid, p_before uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text; v_panel text; ids uuid[]; at int;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
  select t.name into v_name from app.teams t join app.entries e on e.team_id = t.id and e.round_n = p_round where t.id = p_team and t.deleted_at is null and e.state = 'active';
  if not found then raise exception 'not_found'; end if;
  if exists (select from app.scores where round_n = p_round and team_id = p_team) and p_panel is distinct from (select panel_id from app.allotments where round_n = p_round and team_id = p_team) then raise exception 'team_marked'; end if;
  if p_panel is not null and p_panel is distinct from (select panel_id from app.allotments where round_n = p_round and team_id = p_team) and (select submitted_only from app.rounds where n = p_round)
    and not exists (select from app.submissions where round_n = p_round and team_id = p_team) then raise exception 'team_not_submitted'; end if;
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

-- As before, with the submissions of this round and the ones before it.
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
        'sent', (select coalesce(jsonb_agg(jsonb_build_object('n', b.round_n, 'round', q.name, 'fields', q.fields, 'description', b.description, 'links', b.links, 'at', b.at) order by b.round_n desc), '[]') from app.submissions b join app.rounds q on q.n = b.round_n where b.team_id = t.id and b.round_n <= r.n),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('round', q.name, 'text', c.comment) order by c.round_n), '[]') from app.scores c join app.rounds q on q.n = c.round_n where c.team_id = t.id and c.round_n < r.n and c.frozen_at is not null and c.comment <> ''),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'saved', c.saved_at is not null, 'frozen', c.frozen_at is not null) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;
