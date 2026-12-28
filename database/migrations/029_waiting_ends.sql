-- A presentation that Google never lets the site open used to wait for ever, which kept its team out of the late rule
-- and held up the results. Now the tries are counted, and after 2 hours and 10 tries the next one decides.
alter table app.waiting add column tries int not null default 0;

create or replace function app.hold_submission(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := app.valid_submission(p_round, p_description, p_links); v_team uuid := (v->>'team')::uuid; v_at timestamptz := clock_timestamp();
begin
  if p_round = 0 and (select count(*) from app.members where team_id = v_team) > 5 then raise exception 'team_large'; end if;
  insert into app.waiting (round_n, team_id, description, links, by_id, at, tried_at) values (p_round, v_team, v->>'text', v->'links', app.me(), v_at, v_at)
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = excluded.at, tried_at = excluded.tried_at, problems = null, tries = 0;
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = v_team; end if;
  return jsonb_build_object('round', p_round, 'team', v_team, 'at', v_at);
end $$;

-- As before, and 'last' says that this try decides. More than 10 teams stuck for hours means that Google is in
-- trouble, not the teams, so then they all keep waiting.
create or replace function app.claim_waiting(p_round int, p_team uuid, p_most int) returns jsonb language sql volatile security definer set search_path = '' as $$
  with taken as (
    update app.waiting w set tried_at = now(), tries = w.tries + 1 from (
      select x.round_n, x.team_id from app.waiting x join app.teams t on t.id = x.team_id where x.problems is null and x.tried_at < now() - interval '30 seconds' and t.deleted_at is null
        and (p_round is null or x.round_n = p_round) and (p_team is null or x.team_id = p_team) order by x.tried_at limit least(p_most, 32) for update of x skip locked) y
    where w.round_n = y.round_n and w.team_id = y.team_id returning w.*)
  select coalesce(jsonb_agg(jsonb_build_object('round', k.round_n, 'team', k.team_id, 'at', k.at, 'check', r.deck_check,
    'last', k.tries >= 10 and k.at < now() - interval '2 hours'
      and (select count(*) from app.waiting o join app.teams t on t.id = o.team_id where o.round_n = k.round_n and o.problems is null and o.at < now() - interval '2 hours' and t.deleted_at is null) <= 10,
    'link', k.links->>(select f->>'key' from jsonb_array_elements(r.fields) with ordinality z(f, i) where f->>'kind' = 'drive' order by i limit 1))), '[]') from taken k join app.rounds r on r.n = k.round_n
$$;
