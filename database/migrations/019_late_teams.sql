-- While marks entry is open in a round where panels take only teams that submitted, a team joins a panel by itself the
-- first time it submits: the one in its track with the fewest teams, at the end of the queue. An admin can still move it.
create function app.place_late_team() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_track uuid; v_name text; p record;
begin
  if not exists (select from app.rounds where n = new.round_n and marks_open and submitted_only) then return null; end if;
  lock table app.allotments in share row exclusive mode;
  if exists (select from app.allotments where round_n = new.round_n and team_id = new.team_id) then return null; end if;
  select s.track_id, t.name into v_track, v_name from app.teams t join app.statements s on s.id = t.statement_id where t.id = new.team_id and t.deleted_at is null;
  select x.id, x.name into p from app.panels x where x.round_n = new.round_n and x.track_id = v_track order by (select count(*) from app.allotments a where a.panel_id = x.id), x.name limit 1;
  if p.id is null then return null; end if; -- no panel for its track yet, so it waits in the first list
  insert into app.allotments (round_n, team_id, panel_id, position) values (new.round_n, new.team_id, p.id, (select coalesce(max(position), 0) + 1 from app.allotments where panel_id = p.id));
  perform app.write_log('panel.joined', v_name, jsonb_build_object('round', new.round_n, 'to', p.name));
  return null;
end $$;
revoke all on function app.place_late_team() from public;
create trigger place_late_team after insert on app.submissions for each row execute function app.place_late_team();

-- As before. Opening marks entry also gives panels the teams that submitted before it opened.
create or replace function app.set_marks_open(p_round int, p_open boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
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
  if p_open and r.submitted_only then perform app.distribute(p_round); end if;
  perform app.write_log(case when p_open then 'marks.opened' else 'marks.closed' end, r.name, '{}');
  return null;
end $$;
