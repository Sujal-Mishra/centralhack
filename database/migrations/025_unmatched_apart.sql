-- A round can keep presentations that do not match the template off the panels, unless an admin places them by hand.
-- The setting is `no_panel` in rounds.deck_check. Teams already on a panel stay there.
create or replace function app.distribute(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e record; v uuid; done int := 0; left_out int := 0; v_only boolean; waiting int := 0; v_apart boolean; apart int := 0;
begin
  perform app.require_admin();
  lock table app.allotments in share row exclusive mode;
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
  perform app.write_log('panels.distributed', 'Round ' || p_round, jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting, 'unmatched', apart));
  return jsonb_build_object('teams', done, 'without_panel', left_out, 'not_submitted', waiting, 'unmatched', apart);
end $$;

-- As before. A team that was left out joins a panel once it sends a presentation that matches.
create or replace function app.place_late_team() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_track uuid; v_name text; p record;
begin
  if not exists (select from app.rounds where n = new.round_n and marks_open and submitted_only and not (new.deck is not distinct from 'wrong' and coalesce((deck_check->>'no_panel')::boolean, false))) then return null; end if;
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
drop trigger place_late_team on app.submissions;
create trigger place_late_team after insert or update of deck on app.submissions for each row execute function app.place_late_team();

create or replace function app.save_deck_check(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  select deck_check into was from app.rounds where n = p_round and published_at is null for update;
  if not found then raise exception 'round_published'; end if;
  if p is not null and (jsonb_typeof(p->'slides') <> 'array' or jsonb_array_length(p->'slides') not between 1 and 40 or length(p::text) > 60000 or coalesce((p->>'most')::int, 0) not between 0 and 200) then raise exception 'bad_content'; end if;
  update app.rounds set deck_check = p where n = p_round;
  -- Those refused earlier are checked again under the new rule, with the time they were sent.
  if (p->>'accept')::boolean and not coalesce((was->>'accept')::boolean, false) then
    update app.waiting w set problems = null, tried_at = now() - interval '1 minute' where w.round_n = p_round and w.problems is not null and (p_round > 0 or (
      (select count(*) from app.members m where m.team_id = w.team_id) between 2 and 5 and exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = w.team_id and u.gender = 'woman')));
    if p_round = 0 then update app.teams t set locked_at = coalesce(locked_at, now()) where exists (select from app.waiting w where w.round_n = 0 and w.team_id = t.id and w.problems is null); end if;
    update app.entries e set state = 'active' where e.round_n = p_round and e.state = 'disqualified' and exists (select from app.waiting w where w.round_n = p_round and w.team_id = e.team_id and w.problems is null);
  end if;
  perform app.write_log('round.template_check', p_round::text, jsonb_build_object('before', (select jsonb_agg(s->'name') from jsonb_array_elements(was->'slides') s), 'after', (select jsonb_agg(s->'name') from jsonb_array_elements(p->'slides') s), 'most', p->'most', 'accept', p->'accept', 'no_panel', p->'no_panel'));
  return null;
end $$;

-- As before, and judges see which submissions do not match the template.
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
        'sent', (select coalesce(jsonb_agg(jsonb_build_object('n', b.round_n, 'round', q.name, 'fields', q.fields, 'description', b.description, 'links', b.links, 'at', b.at, 'wrong', b.deck is not distinct from 'wrong') order by b.round_n desc), '[]') from app.submissions b join app.rounds q on q.n = b.round_n where b.team_id = t.id and b.round_n <= r.n),
        'comments', (select coalesce(jsonb_agg(jsonb_build_object('round', q.name, 'text', c.comment) order by c.round_n), '[]') from app.scores c join app.rounds q on q.n = c.round_n where c.team_id = t.id and c.round_n < r.n and c.frozen_at is not null and c.comment <> ''),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'saved', c.saved_at is not null, 'frozen', c.frozen_at is not null) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;
