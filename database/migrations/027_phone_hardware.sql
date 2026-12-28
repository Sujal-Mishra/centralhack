-- A mobile number is asked for along with gender, and teams whose problem statement needs hardware can ask for it once they have qualified Round 0.

-- ---------------------------------------------------------------- mobile numbers

-- Ten digits for an Indian number, however it was typed. A number from another country keeps its + and country code. Null when it is neither.
create function app.tidy_phone(p text) returns text language plpgsql immutable set search_path = '' as $$
declare v text := regexp_replace(coalesce(p, ''), '[ ().-]', '', 'g');
begin
  if v ~ '^(\+91|91|0)?[6-9][0-9]{9}$' then return right(v, 10); end if;
  if v ~ '^\+[1-9][0-9]{7,14}$' and v !~ '^\+91' then return v; end if;
  return null;
end $$;
revoke all on function app.tidy_phone(text) from public;

alter table app.users add column phone text check (phone ~ '^([6-9][0-9]{9}|\+[1-9][0-9]{7,14})$');
grant select (phone) on app.users to yantra_api;   -- the policies on this table show a row only to its owner and to admins

drop function app.save_profile(text, text);
create function app.save_profile(p_gender text, p_reg_no text, p_phone text) returns void language plpgsql security definer set search_path = '' as $$
declare u app.users; v_phone text := app.tidy_phone(p_phone);
begin
  select * into u from app.users where id = app.me() and blocked_at is null for update;
  if not found or u.role <> 'participant' then raise exception 'forbidden'; end if;
  -- After Round 0 opens a new person can still fill this in once, but not change it. A mobile number can always change.
  if u.reg_no is not null and app.profile_locked() and (p_gender, p_reg_no) is distinct from (u.gender, u.reg_no) then raise exception 'profile_locked'; end if;
  if p_gender is null or p_gender not in ('woman', 'man', 'other') then raise exception 'bad_gender'; end if;
  if p_reg_no is null or p_reg_no !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' then raise exception 'bad_reg_no'; end if;
  if v_phone is null then raise exception 'bad_phone'; end if;
  update app.users set gender = p_gender, reg_no = p_reg_no, phone = v_phone where id = u.id;
exception when unique_violation then raise exception 'reg_no_taken';
end $$;
revoke all on function app.save_profile(text, text, text) from public;
grant execute on function app.save_profile(text, text, text) to yantra_api;

-- As before, but the mobile number is needed too.
create or replace function app.a_participant() returns app.users language plpgsql stable security definer set search_path = '' as $$
declare u app.users;
begin
  select * into u from app.users where id = app.me() and blocked_at is null and role = 'participant';
  if not found then raise exception 'forbidden'; end if;
  if u.reg_no is null or u.gender is null or u.phone is null then raise exception 'profile_first'; end if;
  return u;
end $$;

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
      update app.users set reg_no = v_reg, gender = v_gender, phone = v_phone, name = case when name = '' then left(btrim(coalesce(m->>'name', '')), 120) else name end where id = u.id;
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

-- ---------------------------------------------------------------- hardware

alter table app.statements add column hardware boolean not null default false;

-- As before, but a problem statement also says whether it needs hardware.
create or replace function app.save_item(p_kind text, p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid()); was jsonb; now_is jsonb; v_on boolean := coalesce((p->>'published')::boolean, false); v_code text;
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
      insert into app.statements (id, track_id, code, title, body, position, published, hardware)
        values (v_id, (p->>'track_id')::uuid, v_code, btrim(p->>'title'), btrim(p->>'body'), (select coalesce(max(position), 0) + 1 from app.statements), v_on, coalesce((p->>'hardware')::boolean, (was->>'hardware')::boolean, false))
        on conflict (id) do update set track_id = excluded.track_id, code = excluded.code, title = excluded.title, body = excluded.body, published = excluded.published, hardware = excluded.hardware;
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

create table app.hardware (
  team_id uuid primary key references app.teams on delete cascade,
  items   jsonb not null check (jsonb_typeof(items) = 'array'),   -- [{"name": "ARDUINO UNO", "quantity": 2}]
  at      timestamptz not null default now()
);
alter table app.hardware enable row level security;
create policy admin_reads_all on app.hardware for select to yantra_api using ((select app.my_role()) = 'admin');
grant select on app.hardware to yantra_api;

create function app.hardware_open(p_team uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from app.entries e join app.rounds r on r.n = e.round_n where e.team_id = p_team and e.round_n = 0 and e.state = 'qualified' and r.published_at is not null)
$$;
revoke all on function app.hardware_open(uuid) from public;

-- What my team has asked for, or null when its problem statement needs no hardware.
create function app.my_hardware() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open', app.hardware_open(t.id), 'items', coalesce(h.items, '[]'), 'at', h.at)
  from app.members m join app.teams t on t.id = m.team_id and t.deleted_at is null join app.statements s on s.id = t.statement_id and s.hardware
  left join app.hardware h on h.team_id = t.id where m.user_id = app.me()
$$;
revoke all on function app.my_hardware() from public;

-- The whole list at once, in capitals. An empty list takes the request back.
create function app.save_hardware(p_items jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team(); x jsonb; v_name text; v_items jsonb := '[]'; names text[] := '{}';
begin
  if not exists (select from app.statements where id = t.statement_id and hardware) or not app.hardware_open(t.id) then raise exception 'hardware_closed'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 30 then raise exception 'bad_hardware'; end if;
  for x in select value from jsonb_array_elements(p_items) loop
    v_name := upper(btrim(regexp_replace(coalesce(x->>'name', ''), '[[:space:][:cntrl:]]+', ' ', 'g')));
    if length(v_name) not between 2 and 80 or coalesce(x->>'quantity', '') !~ '^[1-9][0-9]{0,2}$' then raise exception 'bad_hardware'; end if;
    if v_name = any (names) then raise exception 'hardware_twice' using detail = v_name; end if;
    names := names || v_name; v_items := v_items || jsonb_build_object('name', v_name, 'quantity', (x->>'quantity')::int);
  end loop;
  if v_items = '[]' then delete from app.hardware where team_id = t.id;
  else insert into app.hardware (team_id, items) values (t.id, v_items) on conflict (team_id) do update set items = excluded.items, at = now();
  end if;
  return null;
end $$;
revoke all on function app.save_hardware(jsonb) from public;
grant execute on function app.save_hardware(jsonb) to yantra_api;

-- As before, with the hardware.
create or replace function app.my_team_page() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when x.v->'team' = 'null' then x.v else jsonb_set(jsonb_set(x.v, '{team,hardware}', coalesce(app.my_hardware(), 'null')), '{team,rounds}', coalesce((select jsonb_agg(r || jsonb_build_object('note', d.note,
    'matches', exists (select from app.submissions b join app.members m on m.team_id = b.team_id where b.round_n = d.n and m.user_id = app.me() and b.deck = 'followed'),
    'unmatched', (select b.problems from app.submissions b join app.members m on m.team_id = b.team_id where b.round_n = d.n and m.user_id = app.me() and b.deck = 'wrong'),
    'waiting', (select jsonb_build_object('description', w.description, 'links', w.links, 'at', w.at, 'problems', w.problems) from app.waiting w join app.members m on m.team_id = w.team_id where w.round_n = d.n and m.user_id = app.me()), 'deck',
    case when d.deck_check is not null then jsonb_build_object('slides', (select jsonb_agg(s->'name') from jsonb_array_elements(d.deck_check->'slides') s), 'most', d.deck_check->'most', 'accept', coalesce((d.deck_check->>'accept')::boolean, false), 'field', app.deck_check(d.n)->'field') end) order by i)
    from jsonb_array_elements(x.v->'team'->'rounds') with ordinality y(r, i) join app.rounds d on d.n = (r->>'n')::int), '[]')) end from (select app.my_team() as v) x
$$;
