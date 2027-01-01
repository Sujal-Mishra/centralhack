-- Standalone manual maintenance script: clears participant gender and registration numbers 6+ months after the event.
-- Run manually as yantra_owner after the retention period; never executed automatically by the application.
begin;

do $$
begin
  if exists (
    select from app.rounds
    where closes_at > now() - interval '6 months'
       or (opens_at is not null and published_at is null)
  ) then
    raise exception 'cleanup_blocked: an event round is active or ended less than 6 months ago';
  end if;
end $$;

update app.users
set gender = null,
    reg_no = null
where role = 'participant'
  and coalesce(signed_in_at, created_at) < now() - interval '6 months'
  and (gender is not null or reg_no is not null);

commit;
