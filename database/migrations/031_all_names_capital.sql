-- Every name is kept in capitals, however Google sends it. Until now this was so for students only. Staff names also
-- lose a registration number, since nothing asks staff for one.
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
  v_name := case when u.role <> 'participant' then app.clean(upper(v_name)) when u.reg_no is not null and u.name <> '' then u.name else upper(v_name) end;
  update app.users set google_sub = p_sub, signed_in_at = now(), name = coalesce(nullif(v_name, ''), name) where id = u.id;
  delete from app.sessions where user_id = u.id and expires_at < now();
  -- Staff can see other people's data, so they sign in again each day.
  insert into app.sessions (token_hash, user_id, expires_at)
    values (p_token_hash, u.id, now() + case when u.role = 'participant' then interval '7 days' else interval '12 hours' end);
  return u.id;
end $$;

update app.users set name = case when role = 'participant' then upper(name) else app.clean(upper(name)) end where name <> '';
