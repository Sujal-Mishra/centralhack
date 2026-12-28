-- When every place in the template check is taken, a submission waits its turn from the start, the oldest first, instead
-- of holding the team up. Its link has been opened by then.
create function app.queue_waiting(p_round int, p_team uuid, p_at timestamptz) returns void language sql volatile security definer set search_path = '' as
$$ update app.waiting set tried_at = at - interval '1 day' where round_n = p_round and team_id = p_team and at = p_at and problems is null and tries = 0 $$;

-- "No panel for teams that do not match the template" is now on the Panels page, next to the tick it goes with. It is
-- still `no_panel` in rounds.deck_check. On also means that only teams which have submitted are on panels.
create function app.set_no_panel(p_round int, p_on boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_off int := 0; v jsonb := '{"teams": 0, "taken_off": 0}';
begin
  perform app.require_admin();
  if p_on is null then raise exception 'bad_content'; end if;
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.deck_check is null then raise exception 'check_first'; end if;
  update app.rounds set deck_check = deck_check || jsonb_build_object('no_panel', p_on) where n = p_round;
  if p_on then
    lock table app.allotments in share row exclusive mode;
    delete from app.allotments a where a.round_n = p_round and exists (select from app.submissions b where b.round_n = p_round and b.team_id = a.team_id and b.deck = 'wrong') and not exists (select from app.scores c where c.round_n = p_round and c.team_id = a.team_id);
    get diagnostics v_off = row_count;
    v := app.set_auto_panels(p_round, true);
  elsif r.submitted_only and (r.auto_panels or r.marks_open) then
    v := v || app.distribute(p_round); -- those left out until now
  end if;
  if coalesce((r.deck_check->>'no_panel')::boolean, false) <> p_on then perform app.write_log('panels.unmatched', r.name, jsonb_build_object('on', p_on, 'taken_off', v_off)); end if;
  return v || jsonb_build_object('unmatched_off', v_off);
end $$;

-- As before. Letting teams that have not submitted onto panels also lets those on that do not match.
create or replace function app.set_auto_panels(p_round int, p_on boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_off int := 0; v jsonb := '{"teams": 0}';
begin
  perform app.require_admin();
  if p_on is null then raise exception 'bad_content'; end if;
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  update app.rounds set submitted_only = p_on, auto_panels = p_on, deck_check = case when p_on then deck_check else deck_check - 'no_panel' end where n = p_round;
  if p_on then
    delete from app.allotments a where a.round_n = p_round and not exists (select from app.submissions b where b.round_n = p_round and b.team_id = a.team_id) and not exists (select from app.scores c where c.round_n = p_round and c.team_id = a.team_id);
    get diagnostics v_off = row_count;
    v := app.distribute(p_round);
  end if;
  if r.submitted_only <> p_on or r.auto_panels <> p_on then perform app.write_log('panels.auto', r.name, jsonb_build_object('on', p_on, 'taken_off', v_off)); end if;
  return v || jsonb_build_object('taken_off', v_off);
end $$;

-- As before, and a team whose new presentation does not match leaves its panel, if the round says so and nobody has
-- marked it. One that an admin placed although it did not match stays.
create or replace function app.place_late_team() returns trigger language plpgsql security definer set search_path = '' as $$
declare r app.rounds; v_apart boolean; v_track uuid; v_name text; p record;
begin
  select * into r from app.rounds where n = new.round_n;
  v_apart := coalesce((r.deck_check->>'no_panel')::boolean, false);
  if not ((r.marks_open or r.auto_panels) and r.submitted_only) then return null; end if;
  select s.track_id, t.name into v_track, v_name from app.teams t join app.statements s on s.id = t.statement_id where t.id = new.team_id and t.deleted_at is null;
  if v_apart and new.deck is not distinct from 'wrong' then
    if tg_op = 'UPDATE' and old.deck is distinct from 'wrong' and r.published_at is null then
      lock table app.allotments in share row exclusive mode;
      delete from app.allotments a using app.panels x where a.round_n = new.round_n and a.team_id = new.team_id and x.id = a.panel_id and not exists (select from app.scores c where c.round_n = new.round_n and c.team_id = new.team_id) returning x.name into p;
      if p.name is not null then perform app.write_log('panel.left', v_name, jsonb_build_object('round', new.round_n, 'from', p.name)); end if;
    end if;
    return null;
  end if;
  -- Sending again places a team only if it was left out for not matching, not if an admin took it off.
  if tg_op = 'UPDATE' and not (v_apart and old.deck is not distinct from 'wrong') then return null; end if;
  lock table app.allotments in share row exclusive mode;
  if exists (select from app.allotments where round_n = new.round_n and team_id = new.team_id) then return null; end if;
  select x.id, x.name into p from app.panels x where x.round_n = new.round_n and x.track_id = v_track order by (select count(*) from app.allotments a where a.panel_id = x.id), x.name limit 1;
  if p.id is null then return null; end if; -- no panel for its track yet, so it waits in the first list
  insert into app.allotments (round_n, team_id, panel_id, position) values (new.round_n, new.team_id, p.id, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = p.id));
  perform app.write_log('panel.joined', v_name, jsonb_build_object('round', new.round_n, 'to', p.name));
  return null;
end $$;

-- As before, but saving the check leaves the choice about panels as it is.
create or replace function app.save_deck_check(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  select deck_check into was from app.rounds where n = p_round and published_at is null for update;
  if not found then raise exception 'round_published'; end if;
  if p is not null and (jsonb_typeof(p->'slides') <> 'array' or jsonb_array_length(p->'slides') not between 1 and 40 or length(p::text) > 60000 or coalesce((p->>'most')::int, 0) not between 0 and 200) then raise exception 'bad_content'; end if;
  if was ? 'no_panel' then p := p || jsonb_build_object('no_panel', was->'no_panel'); end if;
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

revoke all on function app.queue_waiting(int, uuid, timestamptz), app.set_no_panel(int, boolean) from public;
grant execute on function app.queue_waiting(int, uuid, timestamptz), app.set_no_panel(int, boolean) to yantra_api;
