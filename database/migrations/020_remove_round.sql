-- Removes the latest round while no team has any work in it. Its settings, criteria and panels go with it; the teams
-- stay qualified in the round before. What it was stays in the log.
create function app.remove_round(p_round int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds;
begin
  perform app.require_admin();
  lock table app.rounds in share row exclusive mode;
  select * into r from app.rounds where n = p_round for update; -- waits for a submission being sent right now
  if not found then raise exception 'not_found'; end if;
  if r.n = 0 or exists (select from app.rounds where n > r.n) then raise exception 'round_not_last'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  if r.marks_open then raise exception 'close_marks_first'; end if;
  if exists (select from app.submissions where round_n = r.n) or exists (select from app.scores where round_n = r.n) or exists (select from app.entries where round_n = r.n and state = 'qualified') then raise exception 'round_in_use'; end if;
  delete from app.allotments where round_n = r.n;
  delete from app.panels where round_n = r.n;
  delete from app.entries where round_n = r.n;
  delete from app.rounds where n = r.n;
  perform app.write_log('round.removed', r.name, jsonb_build_object('was', to_jsonb(r)));
  return null;
end $$;
revoke all on function app.remove_round(int) from public;
grant execute on function app.remove_round(int) to yantra_api;
