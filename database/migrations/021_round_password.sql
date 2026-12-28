-- Removing a round needs the correction password, or a code emailed for just that.
create or replace function app.store_code(p_code text, p_for text) returns text language plpgsql security definer set search_path = '' as $$
declare v app.vault;
begin
  perform app.require_admin();
  if p_for not in ('reset', 'delete', 'round') then raise exception 'bad_content'; end if;
  select * into v from app.vault for update;
  if v.recovery_email is null then raise exception 'vault_empty'; end if;
  update app.vault set code_hash = extensions.crypt(p_code, extensions.gen_salt('bf', 8)), code_for = p_for, code_expires = now() + interval '10 minutes', code_tries = 0;
  perform app.write_log('code.sent', case p_for when 'reset' then 'To reset the correction password' when 'round' then 'To remove a round' else 'To delete a team' end, '{}');
  return v.recovery_email;
end $$;

drop function app.remove_round(int);
create function app.remove_round(p_round int, p_password text, p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; e text;
begin
  perform app.require_admin();
  lock table app.rounds in share row exclusive mode;
  select * into r from app.rounds where n = p_round for update; -- waits for a submission being sent right now
  if not found then raise exception 'not_found'; end if;
  if r.n = 0 or exists (select from app.rounds where n > r.n) then raise exception 'round_not_last'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if exists (select from app.submissions where round_n = r.n) or exists (select from app.scores where round_n = r.n) or exists (select from app.entries where round_n = r.n and state = 'qualified') then raise exception 'round_in_use'; end if;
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
revoke all on function app.remove_round(int, text, text) from public;
grant execute on function app.remove_round(int, text, text) to yantra_api;
