-- Students give their own name, in capitals. Name, registration number, gender and mobile number are theirs to change until Round 0 opens; after that only an admin can.

-- A name in capitals, without the registration number that VIT accounts add at the end. Null when it is not a name.
create function app.tidy_name(p text) returns text language plpgsql immutable set search_path = '' as $$
declare v text := app.clean(btrim(regexp_replace(upper(translate(coalesce(p, ''), '’', '''')), '\s+', ' ', 'g')));
begin
  return case when v ~ '^[A-Z][A-Z .''-]{1,79}$' then v end;
end $$;
revoke all on function app.tidy_name(text) from public;

update app.users set name = case when reg_no is null then upper(name) else app.clean(upper(name)) end where role = 'participant' and name <> '';

-- As before, but Google's name is only a first suggestion: once a student has saved their details, their name stays.
create or replace function app.sign_in(p_sub text, p_email text, p_name text, p_token_hash bytea) returns uuid language plpgsql security definer set search_path = '' as $$
declare u app.users; v_email text := lower(trim(p_email)); v_name text := left(trim(p_name), 120);
begin
  if v_email !~ '^[^@[:space:]]+@(vitstudent|vit)\.ac\.in$' then raise exception 'not_vit'; end if;
  if coalesce(p_sub, '') = '' then raise exception 'not_vit'; end if;
  if v_email like '%@vitstudent.ac.in' then
    insert into app.users (email) values (v_email) on conflict (email) do nothing;
  end if;
  select * into u from app.users where email = v_email for update;
  if not found then raise exception 'staff_not_added'; end if;
  if u.blocked_at is not null then raise exception 'blocked'; end if;
  if u.google_sub is not null and u.google_sub <> p_sub then raise exception 'account_mismatch'; end if;
  if u.role = 'participant' then v_name := case when u.reg_no is not null and u.name <> '' then u.name else upper(v_name) end; end if;
  update app.users set google_sub = p_sub, signed_in_at = now(), name = coalesce(nullif(v_name, ''), name) where id = u.id;
  delete from app.sessions where user_id = u.id and expires_at < now();
  -- Staff can see other people's data, so they sign in again each day.
  insert into app.sessions (token_hash, user_id, expires_at)
    values (p_token_hash, u.id, now() + case when u.role = 'participant' then interval '7 days' else interval '12 hours' end);
  return u.id;
end $$;

-- A null name keeps the one there is.
create function app.save_profile(p_name text, p_gender text, p_reg_no text, p_phone text) returns void language plpgsql security definer set search_path = '' as $$
declare u app.users; v_name text; v_phone text := app.tidy_phone(p_phone);
begin
  select * into u from app.users where id = app.me() and blocked_at is null for update;
  if not found or u.role <> 'participant' then raise exception 'forbidden'; end if;
  if p_name is not null then v_name := app.tidy_name(p_name); if v_name is null then raise exception 'bad_name'; end if;
  else v_name := app.clean(u.name); end if;
  if p_gender is null or p_gender not in ('woman', 'man', 'other') then raise exception 'bad_gender'; end if;
  if p_reg_no is null or p_reg_no !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' then raise exception 'bad_reg_no'; end if;
  if v_phone is null then raise exception 'bad_phone'; end if;
  -- After Round 0 opens a new person can still fill in what is missing, once, but nothing that is there can change.
  if u.reg_no is not null and app.profile_locked() and ((p_gender, p_reg_no) is distinct from (u.gender, u.reg_no) or (u.phone is not null and v_phone <> u.phone) or (u.name <> '' and v_name <> app.clean(u.name))) then raise exception 'profile_locked'; end if;
  update app.users set name = v_name, gender = p_gender, reg_no = p_reg_no, phone = v_phone where id = u.id;
exception when unique_violation then raise exception 'reg_no_taken';
end $$;
revoke all on function app.save_profile(text, text, text, text) from public;
grant execute on function app.save_profile(text, text, text, text) to yantra_api;

-- What the site called until now, kept so that nobody is cut off while an update goes out. The same lock applies.
create or replace function app.save_profile(p_gender text, p_reg_no text, p_phone text) returns void language sql security definer set search_path = '' as
$$ select app.save_profile(null, p_gender, p_reg_no, p_phone) $$;

-- An admin corrects a student's details, whenever that is. Anything left empty stays as it is. Says so when the team is left without a woman.
create function app.set_details(p_user uuid, p_name text, p_gender text, p_reg_no text, p_phone text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u app.users; n app.users; was jsonb; now_is jsonb;
begin
  perform app.require_admin();
  select * into u from app.users where id = p_user for update;
  if not found or u.role <> 'participant' then raise exception 'not_found'; end if;
  n := u;
  if btrim(coalesce(p_name, '')) <> '' then n.name := app.tidy_name(p_name); if n.name is null then raise exception 'bad_name'; end if; end if;
  if coalesce(p_gender, '') <> '' then if p_gender not in ('woman', 'man', 'other') then raise exception 'bad_gender'; end if; n.gender := p_gender; end if;
  if coalesce(p_reg_no, '') <> '' then n.reg_no := upper(btrim(p_reg_no)); if n.reg_no !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' then raise exception 'bad_reg_no'; end if; end if;
  if btrim(coalesce(p_phone, '')) <> '' then n.phone := app.tidy_phone(p_phone); if n.phone is null then raise exception 'bad_phone'; end if; end if;
  was := jsonb_build_object('name', u.name, 'gender', u.gender, 'reg_no', u.reg_no, 'phone', u.phone);
  now_is := jsonb_build_object('name', n.name, 'gender', n.gender, 'reg_no', n.reg_no, 'phone', n.phone);
  if was <> now_is then
    update app.users set name = n.name, gender = n.gender, reg_no = n.reg_no, phone = n.phone where id = u.id;
    perform app.write_log('details.changed', u.email, jsonb_build_object('from', was, 'to', now_is));
  end if;
  return jsonb_build_object('no_woman', (select t.name from app.members m join app.teams t on t.id = m.team_id and t.deleted_at is null where m.user_id = u.id
    and not exists (select from app.members x join app.users w on w.id = x.user_id where x.team_id = t.id and w.gender = 'woman')));
exception when unique_violation then raise exception 'reg_no_taken';
end $$;
revoke all on function app.set_details(uuid, text, text, text, text) from public;
grant execute on function app.set_details(uuid, text, text, text, text) to yantra_api;

-- As before, with names in capitals.
create or replace function app.add_team(p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := upper(regexp_replace(btrim(coalesce(p->>'name', '')), '\s+', ' ', 'g')); v_team uuid; v_lead uuid; v_code text; v_email text; v_reg text; v_gender text; v_phone text; m jsonb; u app.users; ids uuid[] := '{}'; emails text[] := '{}';
begin
  perform app.require_admin();
  if exists (select from app.rounds where n = 0 and published_at is not null) then raise exception 'teams_final'; end if;
  if v_name !~ '^[A-Z0-9][A-Z0-9 _&.-]{1,38}[A-Z0-9]$' then raise exception 'bad_team_name'; end if;
  if exists (select from app.teams where name = v_name and deleted_at is null) then raise exception 'team_name_taken'; end if;
  if not exists (select from app.statements s join app.tracks t on t.id = s.track_id where s.id = (p->>'statement_id')::uuid and s.published and t.published) then raise exception 'pick_statement'; end if;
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
