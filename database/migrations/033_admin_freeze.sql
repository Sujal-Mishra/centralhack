-- An admin can freeze marks for one judge, or for every judge of the round when none is named. The rule is the one judges
-- have: every team on the panel needs saved marks first. After that only the correction password changes them.
create function app.freeze_marks_for(p_round int, p_judge uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_left text; s record; n int := 0;
begin
  perform app.require_admin();
  perform 1 from app.rounds where app.rounds.n = p_round and marks_open for share;
  if not found then raise exception 'marks_closed'; end if;
  if p_judge is not null and not exists (select from app.panel_judges where round_n = p_round and judge_id = p_judge) then raise exception 'not_on_panel'; end if;
  perform 1 from app.allotments where round_n = p_round order by team_id for update;
  select string_agg(coalesce(nullif(u.name, ''), u.email) || ': ' || t.name, ', ' order by u.email, a.position) into v_left
    from app.panel_judges j join app.users u on u.id = j.judge_id join app.allotments a on a.panel_id = j.panel_id join app.teams t on t.id = a.team_id
    where j.round_n = p_round and (p_judge is null or j.judge_id = p_judge) and t.deleted_at is null
      and not exists (select from app.scores c where c.round_n = p_round and c.team_id = a.team_id and c.judge_id = j.judge_id and c.saved_at is not null);
  if v_left is not null then raise exception 'save_first' using detail = v_left; end if;
  for s in update app.scores c set frozen_at = now() from app.allotments a, app.teams t, app.panel_judges j, app.users u
    where j.round_n = p_round and (p_judge is null or j.judge_id = p_judge) and a.panel_id = j.panel_id and a.team_id = c.team_id and t.id = c.team_id and t.deleted_at is null and u.id = j.judge_id
      and c.round_n = p_round and c.judge_id = j.judge_id and c.frozen_at is null returning c.*, t.name, u.email loop
    perform app.write_log('score.frozen', s.name, jsonb_build_object('key', app.score_key(p_round, s.team_id, s.judge_id), 'round', p_round, 'marks', s.marks, 'total', s.total, 'judge', s.email));
    n := n + 1;
  end loop;
  return jsonb_build_object('marks', n);
end $$;
revoke all on function app.freeze_marks_for(int, uuid) from public;
grant execute on function app.freeze_marks_for(int, uuid) to yantra_api;
