-- People, sessions, roles and the sealed activity log.
--
-- The website connects as yantra_api. That account owns nothing and cannot bypass
-- row-level security: it may read the rows its signed-in person is allowed to see, and may
-- change data only through the functions below, which check the person's role themselves.

create schema app;
revoke all on schema app from public;
grant usage on schema app to yantra_api;

create table app.users (
  id               uuid primary key default gen_random_uuid(),
  email            text not null unique check (email = lower(email) and email ~ '^[^@[:space:]]+@(vitstudent|vit)\.ac\.in$'),
  google_sub       text unique,
  name             text not null default '' check (length(name) <= 120),
  role             text not null default 'participant' check (role in ('participant', 'judge', 'display', 'admin')),
  gender           text check (gender in ('woman', 'man', 'other')),
  reg_no           text unique check (reg_no ~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$'),
  is_default_admin boolean not null default false,
  blocked_at       timestamptz,
  signed_in_at     timestamptz,
  created_at       timestamptz not null default now(),
  constraint participants_are_students check (role <> 'participant' or email like '%@vitstudent.ac.in'),
  constraint default_admin_is_admin check (not is_default_admin or (role = 'admin' and blocked_at is null))
);
create unique index one_default_admin on app.users ((true)) where is_default_admin;

-- Only a SHA-256 of each session token is stored, so a copy of this table signs nobody in.
create table app.sessions (
  token_hash bytea primary key check (length(token_hash) = 32),
  user_id    uuid not null references app.users on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on app.sessions (user_id);
create index on app.sessions (expires_at);

-- One row. Later phases add the rest of the event's settings.
create table app.event (
  id              boolean primary key default true check (id),
  round0_opens_at timestamptz
);
insert into app.event default values;

create table app.audit_log (
  id        bigint generated always as identity primary key,
  at        timestamptz not null,
  actor_id  uuid,
  actor     text not null,
  action    text not null,
  target    text not null,
  detail    jsonb not null,
  prev_hash bytea not null,
  hash      bytea not null
);

-- ---------------------------------------------------------------- who is asking

create function app.me() returns uuid language sql stable set search_path = '' as
$$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create function app.my_role() returns text language sql stable security definer set search_path = '' as
$$ select role from app.users where id = app.me() and blocked_at is null $$;

create function app.require_admin() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if app.my_role() is distinct from 'admin' then raise exception 'forbidden'; end if;
end $$;

-- ---------------------------------------------------------------- row-level security

alter table app.users     enable row level security;
alter table app.sessions  enable row level security;
alter table app.event     enable row level security;
alter table app.audit_log enable row level security;

create policy own_row on app.users for select to yantra_api using (id = app.me());
create policy admin_reads_all on app.users for select to yantra_api using ((select app.my_role()) = 'admin');
create policy everyone_reads on app.event for select to yantra_api using (true);
create policy admin_reads_log on app.audit_log for select to yantra_api using ((select app.my_role()) = 'admin');
-- app.sessions has no policy and no grant: only the functions below touch it.

grant select (id, email, name, role, gender, reg_no, is_default_admin, blocked_at, signed_in_at, created_at) on app.users to yantra_api;
grant select on app.event, app.audit_log to yantra_api;

-- ---------------------------------------------------------------- the default admin cannot be changed

create function app.guard_default_admin() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.is_default_admin and (tg_op = 'DELETE' or (new.id, new.email, new.role, new.is_default_admin, new.blocked_at)
      is distinct from (old.id, old.email, old.role, old.is_default_admin, old.blocked_at)) then
    raise exception 'default_admin';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger guard_default_admin before update or delete on app.users for each row execute function app.guard_default_admin();

-- Run by the installer, never by the website.
create function app.ensure_default_admin(p_email text) returns void language plpgsql set search_path = '' as $$
declare v_now text;
begin
  select email into v_now from app.users where is_default_admin;
  if v_now = lower(p_email) then return; end if;
  if v_now is not null then raise exception 'The default admin is already set and cannot be changed'; end if;
  insert into app.users (email, role, is_default_admin) values (lower(p_email), 'admin', true)
    on conflict (email) do update set role = 'admin', is_default_admin = true, blocked_at = null;
  perform app.write_log('default_admin.set', lower(p_email), '{}');
end $$;

-- ---------------------------------------------------------------- activity log: add only, each row sealed to the last

create function app.seal(p_prev bytea, p_id bigint, p_at timestamptz, p_actor_id uuid, p_actor text, p_action text, p_target text, p_detail jsonb)
returns bytea language sql immutable set search_path = '' as $$
  select sha256(p_prev || convert_to(jsonb_build_array(p_id, (extract(epoch from p_at) * 1000000)::bigint, p_actor_id, p_actor, p_action, p_target, p_detail)::text, 'UTF8'))
$$;

create function app.write_log(p_action text, p_target text, p_detail jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_at timestamptz; v_prev bytea; v_actor text;
begin
  perform pg_advisory_xact_lock(727001);  -- one writer at a time, so the chain never forks
  v_at := clock_timestamp();
  select hash into v_prev from app.audit_log order by id desc limit 1;
  v_prev := coalesce(v_prev, '\x'::bytea);
  select email into v_actor from app.users where id = app.me();
  v_actor := coalesce(v_actor, 'installer');
  v_id := nextval(pg_get_serial_sequence('app.audit_log', 'id'));
  insert into app.audit_log (id, at, actor_id, actor, action, target, detail, prev_hash, hash) overriding system value
    values (v_id, v_at, app.me(), v_actor, p_action, p_target, p_detail, v_prev, app.seal(v_prev, v_id, v_at, app.me(), v_actor, p_action, p_target, p_detail));
end $$;

create function app.refuse() returns trigger language plpgsql set search_path = '' as
$$ begin raise exception 'The activity log cannot be changed'; end $$;
create trigger add_only before update or delete on app.audit_log for each row execute function app.refuse();
create trigger no_truncate before truncate on app.audit_log for each statement execute function app.refuse();

create function app.check_log() returns table (ok boolean, entries bigint, broken_at bigint) language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_admin();
  return query
    with r as (
      select l.id, (l.prev_hash = coalesce(lag(l.hash) over (order by l.id), '\x'::bytea)
        and l.hash = app.seal(l.prev_hash, l.id, l.at, l.actor_id, l.actor, l.action, l.target, l.detail)) as good
      from app.audit_log l)
    select coalesce(bool_and(r.good), true), count(*), min(r.id) filter (where not r.good) from r;
end $$;

-- ---------------------------------------------------------------- signing in and out

create function app.sign_in(p_sub text, p_email text, p_name text, p_token_hash bytea) returns uuid language plpgsql security definer set search_path = '' as $$
declare u app.users; v_email text := lower(trim(p_email));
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
  update app.users set google_sub = p_sub, signed_in_at = now(), name = coalesce(nullif(left(trim(p_name), 120), ''), name) where id = u.id;
  delete from app.sessions where user_id = u.id and expires_at < now();
  -- Staff can see other people's data, so they sign in again each day.
  insert into app.sessions (token_hash, user_id, expires_at)
    values (p_token_hash, u.id, now() + case when u.role = 'participant' then interval '7 days' else interval '12 hours' end);
  return u.id;
end $$;

create function app.session_user(p_token_hash bytea) returns table (id uuid, role text, expires_at timestamptz) language sql stable security definer set search_path = '' as $$
  select u.id, u.role, s.expires_at from app.sessions s join app.users u on u.id = s.user_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.blocked_at is null
$$;

create function app.sign_out(p_token_hash bytea) returns void language sql security definer set search_path = '' as
$$ delete from app.sessions where token_hash = p_token_hash $$;

-- ---------------------------------------------------------------- profile

create function app.profile_locked() returns boolean language sql stable security definer set search_path = '' as
$$ select coalesce((select round0_opens_at <= now() from app.event), false) $$;

create function app.save_profile(p_gender text, p_reg_no text) returns void language plpgsql security definer set search_path = '' as $$
declare u app.users;
begin
  select * into u from app.users where id = app.me() and blocked_at is null for update;
  if not found or u.role <> 'participant' then raise exception 'forbidden'; end if;
  -- After Round 0 opens a new person can still fill this in once, but not change it.
  if u.reg_no is not null and app.profile_locked() then raise exception 'profile_locked'; end if;
  if p_gender is null or p_gender not in ('woman', 'man', 'other') then raise exception 'bad_gender'; end if;
  if p_reg_no is null or p_reg_no !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' then raise exception 'bad_reg_no'; end if;
  update app.users set gender = p_gender, reg_no = p_reg_no where id = u.id;
exception when unique_violation then raise exception 'reg_no_taken';
end $$;

-- ---------------------------------------------------------------- admin actions. Each returns the sessions it ended.

create function app.set_role(p_email text, p_role text) returns setof bytea language plpgsql security definer set search_path = '' as $$
declare u app.users; v_email text := lower(trim(p_email));
begin
  perform app.require_admin();
  if v_email is null or v_email !~ '^[^@[:space:]]+@(vitstudent|vit)\.ac\.in$' then raise exception 'not_vit'; end if;
  if p_role is null or p_role not in ('participant', 'judge', 'display', 'admin') then raise exception 'bad_role'; end if;
  if p_role = 'participant' and v_email not like '%@vitstudent.ac.in' then raise exception 'staff_domain'; end if;
  select * into u from app.users where email = v_email for update;
  if not found then
    insert into app.users (email, role) values (v_email, p_role);
    perform app.write_log('role.set', v_email, jsonb_build_object('from', null, 'to', p_role));
    return;
  end if;
  if u.is_default_admin then raise exception 'default_admin'; end if;
  if u.id = app.me() then raise exception 'own_account'; end if;
  if u.role = p_role then return; end if;
  update app.users set role = p_role where id = u.id;
  perform app.write_log('role.set', v_email, jsonb_build_object('from', u.role, 'to', p_role));
  return query delete from app.sessions where user_id = u.id returning token_hash;
end $$;

create function app.set_blocked(p_user uuid, p_blocked boolean) returns setof bytea language plpgsql security definer set search_path = '' as $$
declare u app.users;
begin
  perform app.require_admin();
  select * into u from app.users where id = p_user for update;
  if not found then raise exception 'not_found'; end if;
  if u.is_default_admin then raise exception 'default_admin'; end if;
  if u.id = app.me() then raise exception 'own_account'; end if;
  if p_blocked is null or p_blocked = (u.blocked_at is not null) then return; end if;
  update app.users set blocked_at = case when p_blocked then now() end where id = u.id;
  perform app.write_log(case when p_blocked then 'access.blocked' else 'access.restored' end, u.email, '{}');
  return query delete from app.sessions where user_id = u.id returning token_hash;
end $$;

create function app.set_reg_no(p_user uuid, p_reg_no text) returns void language plpgsql security definer set search_path = '' as $$
declare u app.users;
begin
  perform app.require_admin();
  if p_reg_no is null or p_reg_no !~ '^[0-9]{2}[A-Z]{3}[0-9]{4}$' then raise exception 'bad_reg_no'; end if;
  select * into u from app.users where id = p_user for update;
  if not found or u.role <> 'participant' then raise exception 'not_found'; end if;
  if u.reg_no = p_reg_no then return; end if;
  update app.users set reg_no = p_reg_no where id = u.id;
  perform app.write_log('reg_no.changed', u.email, jsonb_build_object('from', u.reg_no, 'to', p_reg_no));
exception when unique_violation then raise exception 'reg_no_taken';
end $$;

-- ---------------------------------------------------------------- what the website may call

revoke all on all functions in schema app from public;
grant execute on function app.me(), app.my_role(), app.check_log(), app.profile_locked(),
  app.sign_in(text, text, text, bytea), app.session_user(bytea), app.sign_out(bytea),
  app.save_profile(text, text), app.set_role(text, text), app.set_blocked(uuid, boolean), app.set_reg_no(uuid, text) to yantra_api;
