-- Optional per-statement team limits and pre-flight submission/deck-check helpers.
alter table app.statements add column if not exists max_teams int check (max_teams is null or max_teams between 1 and 10000);

create or replace function app.save_item(p_kind text, p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid()); was jsonb; now_is jsonb; v_on boolean := coalesce((p->>'published')::boolean, false); v_code text; v_max int;
begin
  perform app.require_admin();
  if p_kind is null or p_kind not in ('tracks', 'statements', 'timeline', 'faq') then raise exception 'not_found'; end if;
  if p_id is not null then
    execute format('select to_jsonb(t) from app.%I t where id = $1 for update', p_kind) into was using p_id;
    if was is null then raise exception 'not_found'; end if;
  end if;
  case p_kind
    when 'tracks' then
      insert into app.tracks (id, name, summary, position, published)
        values (v_id, btrim(p->>'name'), btrim(coalesce(p->>'summary', '')), (select coalesce(max(position), 0) + 1 from app.tracks), v_on)
        on conflict (id) do update set name = excluded.name, summary = excluded.summary, published = excluded.published;
    when 'statements' then
      v_code := coalesce(nullif(upper(btrim(p->>'code')), ''), case when was->>'track_id' = p->>'track_id' then was->>'code' end, app.next_statement_code((p->>'track_id')::uuid));
      v_max := case when p ? 'max_teams' then nullif(btrim(coalesce(p->>'max_teams', '')), '')::int else (was->>'max_teams')::int end;
      if v_max is not null and v_max not between 1 and 10000 then raise exception 'bad_content'; end if;
      insert into app.statements (id, track_id, code, title, body, position, published, hardware, max_teams)
        values (v_id, (p->>'track_id')::uuid, v_code, btrim(p->>'title'), btrim(p->>'body'), (select coalesce(max(position), 0) + 1 from app.statements), v_on, coalesce((p->>'hardware')::boolean, (was->>'hardware')::boolean, false), v_max)
        on conflict (id) do update set track_id = excluded.track_id, code = excluded.code, title = excluded.title, body = excluded.body, published = excluded.published, hardware = excluded.hardware, max_teams = excluded.max_teams;
    when 'timeline' then
      insert into app.timeline (id, title, detail, starts_at, ends_at, published)
        values (v_id, btrim(p->>'title'), btrim(coalesce(p->>'detail', '')), (p->>'starts_at')::timestamptz, (p->>'ends_at')::timestamptz, v_on)
        on conflict (id) do update set title = excluded.title, detail = excluded.detail, starts_at = excluded.starts_at, ends_at = excluded.ends_at, published = excluded.published;
    when 'faq' then
      insert into app.faq (id, question, answer, position, published)
        values (v_id, btrim(p->>'question'), btrim(p->>'answer'), (select coalesce(max(position), 0) + 1 from app.faq), v_on)
        on conflict (id) do update set question = excluded.question, answer = excluded.answer, published = excluded.published;
  end case;
  execute format('select to_jsonb(t) from app.%I t where id = $1', p_kind) into now_is using v_id;
  if was is distinct from now_is then
    perform app.write_log(p_kind || case when was is null then '.added' else '.changed' end, coalesce(now_is->>'name', now_is->>'title', now_is->>'question'), jsonb_build_object('from', was, 'to', now_is));
  end if;
  return v_id;
exception
  when unique_violation then raise exception 'already_used';
  when foreign_key_violation then raise exception 'bad_content';
end $$;

create or replace function app.create_team(p_name text, p_statement uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := upper(regexp_replace(btrim(p_name), '\s+', ' ', 'g')); v_id uuid; v_max int;
begin
  perform app.a_participant();
  if not app.registration_open() then raise exception 'registration_closed'; end if;
  if exists (select from app.members where user_id = app.me()) then raise exception 'has_team'; end if;
  select s.max_teams into v_max from app.statements s join app.tracks t on t.id = s.track_id where s.id = p_statement and s.published and t.published for update of s;
  if not found then raise exception 'pick_statement'; end if;
  if v_max is not null and (select count(*) from app.teams where statement_id = p_statement and deleted_at is null) >= v_max then raise exception 'statement_full'; end if;
  if v_name is null or v_name !~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$' then raise exception 'bad_team_name'; end if;
  insert into app.teams (name, code, lead_id, statement_id) values (v_name, app.new_code(), app.me(), p_statement) returning id into v_id;
  insert into app.members (user_id, team_id) values (app.me(), v_id);
  insert into app.entries (team_id, round_n) values (v_id, 0);
  return null;
exception when unique_violation then
  if exists (select from app.members where user_id = app.me()) then raise exception 'has_team'; end if;
  raise exception 'team_name_taken';
end $$;

create or replace function app.change_statement(p_statement uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team(); v_max int;
begin
  if app.team_locked(t) then raise exception 'team_locked'; end if;
  select s.max_teams into v_max from app.statements s join app.tracks x on x.id = s.track_id where s.id = p_statement and s.published and x.published for update of s;
  if not found then raise exception 'pick_statement'; end if;
  if t.statement_id = p_statement then return null; end if;
  if v_max is not null and (select count(*) from app.teams where statement_id = p_statement and deleted_at is null) >= v_max then raise exception 'statement_full'; end if;
  update app.teams set statement_id = p_statement where id = t.id;
  return null;
end $$;

create or replace function app.add_team(p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := upper(regexp_replace(btrim(coalesce(p->>'name', '')), '\s+', ' ', 'g')); v_team uuid; v_lead uuid; v_code text; v_email text; v_reg text; v_gender text; v_phone text; v_max int; m jsonb; u app.users; ids uuid[] := '{}'; emails text[] := '{}';
begin
  perform app.require_admin();
  if exists (select from app.rounds where n = 0 and published_at is not null) then raise exception 'teams_final'; end if;
  if v_name !~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$' then raise exception 'bad_team_name'; end if;
  if exists (select from app.teams where name = v_name and deleted_at is null) then raise exception 'team_name_taken'; end if;
  select s.max_teams into v_max from app.statements s join app.tracks t on t.id = s.track_id where s.id = (p->>'statement_id')::uuid and s.published and t.published for update of s;
  if not found then raise exception 'pick_statement'; end if;
  if v_max is not null and (select count(*) from app.teams where statement_id = (p->>'statement_id')::uuid and deleted_at is null) >= v_max then raise exception 'statement_full'; end if;
  if jsonb_typeof(p->'members') is distinct from 'array' then raise exception 'bad_content'; end if;
  if jsonb_array_length(p->'members') not between 1 and 5 then raise exception 'member_count'; end if;
  for m in select * from jsonb_array_elements(p->'members') loop
    v_email := lower(btrim(coalesce(m->>'email', ''))); v_reg := nullif(upper(btrim(coalesce(m->>'reg_no', ''))), ''); v_gender := nullif(m->>'gender', ''); v_phone := app.tidy_phone(m->>'phone');
    if v_email !~ '^[^@[:space:]]+@vitstudent\.ac\.in$' then raise exception 'member_email' using detail = v_email; end if;
    if v_email = any (emails) then raise exception 'member_twice' using detail = v_email; end if;
    insert into app.users (email) values (v_email) on conflict (email) do nothing;
    select * into u from app.users where email = v_email for update;
    if u.role <> 'participant' then raise exception 'member_staff' using detail = v_email; end if;
    if u.blocked_at is not null then raise exception 'member_blocked' using detail = v_email; end if;
    if exists (select from app.members where user_id = u.id) then raise exception 'member_has_team' using detail = v_email; end if;
    -- What a student entered themselves is kept.
    if u.reg_no is null or u.gender is null or u.phone is null then
      v_reg := coalesce(u.reg_no, v_reg); v_gender := coalesce(u.gender, v_gender); v_phone := coalesce(u.phone, v_phone);
      if v_reg is null or v_reg !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' or v_gender is null or v_gender not in ('woman', 'man', 'other') or v_phone is null then raise exception 'member_details' using detail = v_email; end if;
      if exists (select from app.users where reg_no = v_reg and id <> u.id) then raise exception 'member_reg_no' using detail = v_email; end if;
      update app.users set reg_no = v_reg, gender = v_gender, phone = v_phone, name = case when name = '' then coalesce(app.tidy_name(m->>'name'), '') else name end where id = u.id;
    end if;
    ids := ids || u.id; emails := emails || v_email;
  end loop;
  v_lead := ids[1];
  insert into app.teams (name, code, lead_id, statement_id) values (v_name, app.new_code(), v_lead, (p->>'statement_id')::uuid) returning id, code into v_team, v_code;
  insert into app.members (user_id, team_id, joined_at) select x, v_team, now() + i * interval '1 microsecond' from unnest(ids) with ordinality y(x, i);
  insert into app.entries (team_id, round_n) values (v_team, 0);
  perform app.write_log('team.added', v_name, jsonb_build_object('team', v_team, 'members', to_jsonb(emails)));
  return jsonb_build_object('name', v_name, 'code', v_code);
exception when unique_violation then raise exception 'already_used';
end $$;

-- Verifies lead ownership, enrollment, round window, and active deck check before fetching external links.
create or replace function app.check_deck_ready(p_round int) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare t app.teams; r app.rounds;
begin
  perform app.a_participant();
  if not exists (select from app.members where user_id = app.me()) then raise exception 'not_found'; end if;
  select x.* into t from app.teams x where x.lead_id = app.me() and x.deleted_at is null;
  if not found then raise exception 'lead_only'; end if;
  select * into r from app.rounds where n = p_round;
  if not found or not app.round_visible(p_round) or not exists (select from app.entries where team_id = t.id and round_n = p_round) then raise exception 'not_in_round'; end if;
  if r.deck_check is null then raise exception 'not_found'; end if;
  if r.opens_at is null or clock_timestamp() < r.opens_at then raise exception 'round_not_open'; end if;
  if clock_timestamp() >= r.closes_at then raise exception 'round_closed'; end if;
  if not exists (select from app.entries where team_id = t.id and round_n = p_round and state = 'active') then raise exception 'round_closed'; end if;
  return app.deck_check(p_round);
end $$;

revoke all on function app.save_item(text, uuid, jsonb), app.create_team(text, uuid), app.change_statement(uuid), app.add_team(jsonb), app.valid_submission(int, text, jsonb), app.check_deck_ready(int) from public;
grant execute on function app.save_item(text, uuid, jsonb), app.create_team(text, uuid), app.change_statement(uuid), app.add_team(jsonb), app.valid_submission(int, text, jsonb), app.check_deck_ready(int) to yantra_api;
