-- With the template check on, a presentation counts as submitted only once it is found to match. Until then what the
-- team sent is kept here with the time it was sent, so a slow answer from Google never costs a team its deadline.
create table app.waiting (
  round_n     int not null,
  team_id     uuid not null,
  description text not null,
  links       jsonb not null,
  by_id       uuid not null references app.users,
  at          timestamptz not null default now(),  -- also tells one sending from the next
  tried_at    timestamptz not null default now(),
  problems    jsonb,                               -- null while waiting, else why it does not match
  primary key (round_n, team_id),
  foreign key (round_n, team_id) references app.entries on delete cascade
);
create index on app.waiting (team_id);
create index on app.waiting (tried_at) where problems is null;
alter table app.waiting enable row level security;
create policy admin_reads_all on app.waiting for select to yantra_api using ((select app.my_role()) = 'admin');
grant select on app.waiting to yantra_api;

-- The rules for sending, as before, now used by both ways of sending.
create function app.valid_submission(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team(); r app.rounds; f jsonb; v_links jsonb := '{}'; v_url text; v_text text := btrim(coalesce(p_description, '')); v_words int;
begin
  select * into r from app.rounds where n = p_round for share;
  if not found or not app.round_visible(p_round) or not exists (select from app.entries where team_id = t.id and round_n = p_round) then raise exception 'not_in_round'; end if;
  if r.opens_at is null or clock_timestamp() < r.opens_at then raise exception 'round_not_open'; end if;
  if clock_timestamp() >= r.closes_at then raise exception 'round_closed'; end if;
  if not exists (select from app.entries where team_id = t.id and round_n = p_round and state = 'active') then raise exception 'round_closed'; end if;
  if length(v_text) > 6000 then raise exception 'bad_content'; end if;
  if p_round = 0 then
    if (select count(*) from app.members where team_id = t.id) < 2 then raise exception 'team_small'; end if;
    if not exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id and u.gender = 'woman') then raise exception 'team_woman'; end if;
    v_words := (select count(*) from regexp_split_to_table(v_text, '\s+') w where w <> '');
    if v_words not between 100 and 300 then raise exception 'word_count'; end if;
  end if;
  for f in select * from jsonb_array_elements(r.fields) loop
    v_url := btrim(coalesce(p_links->>(f->>'key'), ''));
    if v_url = '' then
      if (f->>'required')::boolean then raise exception 'missing_link'; end if;
    elsif app.link_ok(f->>'kind', v_url) then v_links := v_links || jsonb_build_object(f->>'key', v_url);
    else raise exception 'bad_link'; end if;
  end loop;
  return jsonb_build_object('team', t.id, 'text', v_text, 'links', v_links);
end $$;

create or replace function app.submit(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := app.valid_submission(p_round, p_description, p_links); v_team uuid := (v->>'team')::uuid;
begin
  insert into app.submissions (team_id, round_n, description, links, by_id) values (v_team, p_round, v->>'text', v->'links', app.me())
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = now();
  delete from app.waiting where round_n = p_round and team_id = v_team;
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = v_team; end if;
  return null;
end $$;

-- Keeps what a team sends until its presentation has been checked. What was accepted before stays until then.
create function app.hold_submission(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := app.valid_submission(p_round, p_description, p_links); v_team uuid := (v->>'team')::uuid; v_at timestamptz := clock_timestamp();
begin
  if p_round = 0 and (select count(*) from app.members where team_id = v_team) > 5 then raise exception 'team_large'; end if;
  insert into app.waiting (round_n, team_id, description, links, by_id, at, tried_at) values (p_round, v_team, v->>'text', v->'links', app.me(), v_at, v_at)
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = excluded.at, tried_at = excluded.tried_at, problems = null;
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = v_team; end if;
  return jsonb_build_object('round', p_round, 'team', v_team, 'at', v_at);
end $$;

-- Takes some of those waiting, the longest first, each at most every 30 seconds and by one server at a time.
create function app.claim_waiting(p_round int, p_team uuid, p_most int) returns jsonb language sql volatile security definer set search_path = '' as $$
  with taken as (
    update app.waiting w set tried_at = now() from (
      select x.round_n, x.team_id from app.waiting x join app.teams t on t.id = x.team_id where x.problems is null and x.tried_at < now() - interval '30 seconds' and t.deleted_at is null
        and (p_round is null or x.round_n = p_round) and (p_team is null or x.team_id = p_team) order by x.tried_at limit least(p_most, 32) for update of x skip locked) y
    where w.round_n = y.round_n and w.team_id = y.team_id returning w.*)
  select coalesce(jsonb_agg(jsonb_build_object('round', k.round_n, 'team', k.team_id, 'at', k.at, 'check', r.deck_check,
    'link', k.links->>(select f->>'key' from jsonb_array_elements(r.fields) with ordinality z(f, i) where f->>'kind' = 'drive' order by i limit 1))), '[]') from taken k join app.rounds r on r.n = k.round_n
$$;
create function app.claim_mine(p_round int) returns jsonb language sql volatile security definer set search_path = '' as
$$ select app.claim_waiting(p_round, (app.my_led_team()).id, 1) $$;

-- What the check found. p_at makes sure it was about the newest sending. p_deck is 'followed', or null if there was
-- nothing to check; p_problems says why it does not match.
create function app.finish_waiting(p_round int, p_team uuid, p_at timestamptz, p_deck text, p_problems jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare w app.waiting;
begin
  perform 1 from app.teams where id = p_team for update;
  select * into w from app.waiting where round_n = p_round and team_id = p_team and at = p_at for update;
  if not found then return jsonb_build_object('status', 'replaced'); end if;
  if p_problems is not null then
    update app.waiting set problems = p_problems where round_n = p_round and team_id = p_team;
    -- It was not accepted, so the team can still change, unless something was accepted before.
    if p_round = 0 then update app.teams set locked_at = null where id = p_team and not exists (select from app.submissions where round_n = 0 and team_id = p_team); end if;
    return jsonb_build_object('status', 'refused');
  end if;
  insert into app.submissions (team_id, round_n, description, links, by_id, at, deck) values (p_team, p_round, w.description, w.links, w.by_id, w.at, p_deck)
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = excluded.at, deck = excluded.deck;
  delete from app.waiting where round_n = p_round and team_id = p_team;
  return jsonb_build_object('status', 'accepted');
end $$;

-- As before, but a team whose presentation is still waiting to be checked is not late.
create or replace function app.apply_deadlines() returns int language plpgsql security definer set search_path = '' as $$
declare r app.rounds; n_out int; total int := 0;
begin
  for r in select * from app.rounds where disqualify_late and closes_at <= now() and published_at is null loop
    update app.entries e set state = 'disqualified' where e.round_n = r.n and e.state = 'active' and not exists (select from app.submissions s where s.round_n = e.round_n and s.team_id = e.team_id)
      and not exists (select from app.waiting w where w.round_n = e.round_n and w.team_id = e.team_id and w.problems is null);
    get diagnostics n_out = row_count;
    if n_out > 0 then perform app.write_log('round.late', r.name, jsonb_build_object('teams', n_out)); total := total + n_out; end if;
  end loop;
  return total;
end $$;

-- As before, but not while presentations are still waiting to be checked.
create or replace function app.publish_round(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds;
begin
  perform app.require_admin();
  perform app.apply_deadlines();
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if r.closes_at is null or r.closes_at > now() then raise exception 'round_still_open'; end if;
  if exists (select from app.waiting w join app.teams t on t.id = w.team_id where w.round_n = p_round and w.problems is null and t.deleted_at is null) then raise exception 'decks_waiting'; end if;
  update app.entries set state = 'not_qualified' where round_n = p_round and state = 'active';
  update app.rounds set published_at = now() where n = p_round;
  perform app.log_qualifiers(p_round, 'round.published');
  return null;
end $$;

create or replace function app.remove_round(p_round int, p_password text, p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; e text;
begin
  perform app.require_admin();
  lock table app.rounds in share row exclusive mode;
  select * into r from app.rounds where n = p_round for update; -- waits for a submission being sent right now
  if not found then raise exception 'not_found'; end if;
  if r.n = 0 or exists (select from app.rounds where n > r.n) then raise exception 'round_not_last'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if exists (select from app.submissions where round_n = r.n) or exists (select from app.waiting where round_n = r.n) or exists (select from app.scores where round_n = r.n) or exists (select from app.entries where round_n = r.n and state = 'qualified') then raise exception 'round_in_use'; end if;
  -- Last, since a right code is used up. It returns rather than raises, so that wrong tries are counted.
  e := case when coalesce(p_code, '') <> '' then app.check_code(p_code, 'round') else app.check_password(p_password) end;
  if e is not null then return jsonb_build_object('error', e); end if;
  delete from app.allotments where round_n = r.n;
  delete from app.panels where round_n = r.n;
  delete from app.entries where round_n = r.n;
  delete from app.rounds where n = r.n;
  perform app.write_log('round.removed', r.name, jsonb_build_object('was', to_jsonb(r)));
  return null;
end $$;

-- As before, with how the check stands.
create or replace function app.my_team_page() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when x.v->'team' = 'null' then x.v else jsonb_set(x.v, '{team,rounds}', coalesce((select jsonb_agg(r || jsonb_build_object('note', d.note,
    'matches', exists (select from app.submissions b join app.members m on m.team_id = b.team_id where b.round_n = d.n and m.user_id = app.me() and b.deck = 'followed'),
    'waiting', (select jsonb_build_object('description', w.description, 'links', w.links, 'at', w.at, 'problems', w.problems) from app.waiting w join app.members m on m.team_id = w.team_id where w.round_n = d.n and m.user_id = app.me()), 'deck',
    case when d.deck_check is not null then jsonb_build_object('slides', (select jsonb_agg(s->'name') from jsonb_array_elements(d.deck_check->'slides') s), 'most', d.deck_check->'most', 'field', app.deck_check(d.n)->'field') end) order by i)
    from jsonb_array_elements(x.v->'team'->'rounds') with ordinality y(r, i) join app.rounds d on d.n = (r->>'n')::int), '[]')) end from (select app.my_team() as v) x
$$;

revoke all on function app.valid_submission(int, text, jsonb), app.hold_submission(int, text, jsonb), app.claim_waiting(int, uuid, int), app.claim_mine(int), app.finish_waiting(int, uuid, timestamptz, text, jsonb) from public;
grant execute on function app.hold_submission(int, text, jsonb), app.claim_waiting(int, uuid, int), app.claim_mine(int), app.finish_waiting(int, uuid, timestamptz, text, jsonb) to yantra_api;
