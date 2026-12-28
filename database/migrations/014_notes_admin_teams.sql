-- A note on each round that teams read when they submit, and teams made by an admin.
--
-- A note is a list of lines: {"li": true, "s": [{"t": "text", "b": true, "u": true, "z": "s, l or x"}]}. It is never
-- HTML, so nothing written in it can run on a page.
alter table app.rounds add column note jsonb;

create function app.save_note(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb := nullif(p->'note', 'null'); v_name text;
begin
  perform app.require_admin();
  select name into v_name from app.rounds where n = p_round and published_at is null for update;
  if not found then raise exception 'already_published'; end if;
  if v is not null then
    if jsonb_typeof(v) <> 'array' then raise exception 'bad_note'; end if;
    if jsonb_array_length(v) not between 1 and 200 or length(v::text) > 60000 then raise exception 'bad_note'; end if;
    if exists (select from jsonb_array_elements(v) l where jsonb_typeof(l->'s') is distinct from 'array') then raise exception 'bad_note'; end if;
    if exists (select from jsonb_array_elements(v) l, jsonb_array_elements(l->'s') x where jsonb_typeof(x->'t') is distinct from 'string' or coalesce(x->>'z', 'l') not in ('s', 'l', 'x')) then raise exception 'bad_note'; end if;
    if (select coalesce(sum(length(x->>'t')), 0) from jsonb_array_elements(v) l, jsonb_array_elements(l->'s') x) not between 1 and 5000 then raise exception 'bad_note'; end if;
  end if;
  update app.rounds set note = v where n = p_round;
  perform app.write_log('round.note', v_name, jsonb_build_object('note', v));
  return null;
end $$;

-- What my_team says, with each round's note and the slides it asks for.
create or replace function app.my_team_page() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when x.v->'team' = 'null' then x.v else jsonb_set(x.v, '{team,rounds}', coalesce((select jsonb_agg(r || jsonb_build_object('note', d.note, 'deck',
    case when d.deck_check is not null then jsonb_build_object('slides', (select jsonb_agg(s->'name') from jsonb_array_elements(d.deck_check->'slides') s), 'most', d.deck_check->'most', 'field', app.deck_check(d.n)->'field') end) order by i)
    from jsonb_array_elements(x.v->'team'->'rounds') with ordinality y(r, i) join app.rounds d on d.n = (r->>'n')::int), '[]')) end from (select app.my_team() as v) x
$$;

-- Makes a team for students, who may not have signed in yet. The first member leads it. Works outside the registration
-- dates too. The rules on size and on having a woman are checked, as for every team, when it submits Round 0.
create function app.add_team(p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := upper(regexp_replace(btrim(coalesce(p->>'name', '')), '\s+', ' ', 'g')); v_team uuid; v_lead uuid; v_code text; v_email text; v_reg text; v_gender text; m jsonb; u app.users; ids uuid[] := '{}'; emails text[] := '{}';
begin
  perform app.require_admin();
  if exists (select from app.rounds where n = 0 and published_at is not null) then raise exception 'teams_final'; end if;
  if v_name !~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$' then raise exception 'bad_team_name'; end if;
  if exists (select from app.teams where name = v_name and deleted_at is null) then raise exception 'team_name_taken'; end if;
  if not exists (select from app.statements s join app.tracks t on t.id = s.track_id where s.id = (p->>'statement_id')::uuid and s.published and t.published) then raise exception 'pick_statement'; end if;
  if jsonb_typeof(p->'members') is distinct from 'array' then raise exception 'bad_content'; end if;
  if jsonb_array_length(p->'members') not between 1 and 5 then raise exception 'member_count'; end if;
  for m in select * from jsonb_array_elements(p->'members') loop
    v_email := lower(btrim(coalesce(m->>'email', ''))); v_reg := nullif(upper(btrim(coalesce(m->>'reg_no', ''))), ''); v_gender := nullif(m->>'gender', '');
    if v_email !~ '^[^@[:space:]]+@vitstudent\.ac\.in$' then raise exception 'member_email' using detail = v_email; end if;
    if v_email = any (emails) then raise exception 'member_twice' using detail = v_email; end if;
    insert into app.users (email) values (v_email) on conflict (email) do nothing;
    select * into u from app.users where email = v_email for update;
    if u.role <> 'participant' then raise exception 'member_staff' using detail = v_email; end if;
    if u.blocked_at is not null then raise exception 'member_blocked' using detail = v_email; end if;
    if exists (select from app.members where user_id = u.id) then raise exception 'member_has_team' using detail = v_email; end if;
    -- What a student entered themselves is kept.
    if u.reg_no is null or u.gender is null then
      v_reg := coalesce(u.reg_no, v_reg); v_gender := coalesce(u.gender, v_gender);
      if v_reg is null or v_reg !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' or v_gender is null or v_gender not in ('woman', 'man', 'other') then raise exception 'member_details' using detail = v_email; end if;
      if exists (select from app.users where reg_no = v_reg and id <> u.id) then raise exception 'member_reg_no' using detail = v_email; end if;
      update app.users set reg_no = v_reg, gender = v_gender, name = case when name = '' then left(btrim(coalesce(m->>'name', '')), 120) else name end where id = u.id;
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

revoke all on function app.save_note(int, jsonb), app.add_team(jsonb) from public;
grant execute on function app.save_note(int, jsonb), app.add_team(jsonb) to yantra_api;
