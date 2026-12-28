-- A round can accept presentations that do not match the template. They keep that status, with the reasons.
alter table app.submissions add column problems jsonb;
alter table app.submissions drop constraint submissions_deck_check;
alter table app.submissions add constraint submissions_deck_check check (deck in ('followed', 'unread', 'wrong'));

create or replace function app.submit(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := app.valid_submission(p_round, p_description, p_links); v_team uuid := (v->>'team')::uuid;
begin
  insert into app.submissions (team_id, round_n, description, links, by_id) values (v_team, p_round, v->>'text', v->'links', app.me())
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = now(), problems = null;
  delete from app.waiting where round_n = p_round and team_id = v_team;
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = v_team; end if;
  return null;
end $$;

create or replace function app.finish_waiting(p_round int, p_team uuid, p_at timestamptz, p_deck text, p_problems jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare w app.waiting;
begin
  perform 1 from app.teams where id = p_team for update;
  select * into w from app.waiting where round_n = p_round and team_id = p_team and at = p_at for update;
  if not found then return jsonb_build_object('status', 'replaced'); end if;
  if p_problems is not null and p_deck is distinct from 'wrong' then
    update app.waiting set problems = p_problems where round_n = p_round and team_id = p_team;
    -- It was not accepted, so the team can still change, unless something was accepted before.
    if p_round = 0 then update app.teams set locked_at = null where id = p_team and not exists (select from app.submissions where round_n = 0 and team_id = p_team); end if;
    return jsonb_build_object('status', 'refused');
  end if;
  insert into app.submissions (team_id, round_n, description, links, by_id, at, deck, problems) values (p_team, p_round, w.description, w.links, w.by_id, w.at, p_deck, p_problems)
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = excluded.at, deck = excluded.deck, problems = excluded.problems;
  delete from app.waiting where round_n = p_round and team_id = p_team;
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = p_team; end if;
  return jsonb_build_object('status', 'accepted');
end $$;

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
  perform app.write_log('round.template_check', p_round::text, jsonb_build_object('before', (select jsonb_agg(s->'name') from jsonb_array_elements(was->'slides') s), 'after', (select jsonb_agg(s->'name') from jsonb_array_elements(p->'slides') s), 'most', p->'most', 'accept', p->'accept'));
  return null;
end $$;

create or replace function app.my_team_page() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when x.v->'team' = 'null' then x.v else jsonb_set(x.v, '{team,rounds}', coalesce((select jsonb_agg(r || jsonb_build_object('note', d.note,
    'matches', exists (select from app.submissions b join app.members m on m.team_id = b.team_id where b.round_n = d.n and m.user_id = app.me() and b.deck = 'followed'),
    'unmatched', (select b.problems from app.submissions b join app.members m on m.team_id = b.team_id where b.round_n = d.n and m.user_id = app.me() and b.deck = 'wrong'),
    'waiting', (select jsonb_build_object('description', w.description, 'links', w.links, 'at', w.at, 'problems', w.problems) from app.waiting w join app.members m on m.team_id = w.team_id where w.round_n = d.n and m.user_id = app.me()), 'deck',
    case when d.deck_check is not null then jsonb_build_object('slides', (select jsonb_agg(s->'name') from jsonb_array_elements(d.deck_check->'slides') s), 'most', d.deck_check->'most', 'accept', coalesce((d.deck_check->>'accept')::boolean, false), 'field', app.deck_check(d.n)->'field') end) order by i)
    from jsonb_array_elements(x.v->'team'->'rounds') with ordinality y(r, i) join app.rounds d on d.n = (r->>'n')::int), '[]')) end from (select app.my_team() as v) x
$$;
