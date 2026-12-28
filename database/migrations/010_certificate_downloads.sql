-- Everyone who has earned a certificate, for admins to download and print, before or after it is released.
create function app.certificate_people(p_kind text) returns table (id text, team text, person text, data jsonb) language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_admin();
  return query
    with base as (
      select u.id as user_id, x.id as team_id, x.name as team, app.clean(u.name) as person,
        jsonb_build_object('name', app.clean(u.name), 'reg_no', u.reg_no, 'team', x.name, 'track', k.name, 'statement', s.title) as data
      from app.members m join app.users u on u.id = m.user_id join app.teams x on x.id = m.team_id join app.statements s on s.id = x.statement_id join app.tracks k on k.id = s.track_id
      where x.deleted_at is null and u.blocked_at is null)
    select b.user_id::text, b.team, b.person, b.data from base b
      where p_kind = 'participation' and exists (select from app.entries e where e.team_id = b.team_id and e.round_n = 0 and e.state = 'qualified')
    union all
    select w.id || '.' || b.user_id, b.team, b.person, b.data || jsonb_build_object('title', w.title, 'rank', w.rank, 'track', coalesce(k.name, 'Overall'))
      from app.winners w join base b on b.team_id = w.team_id left join app.tracks k on k.id = w.track_id where p_kind = 'winner'
    order by 2, 3, 1;
end $$;
revoke all on function app.certificate_people(text) from public;
grant execute on function app.certificate_people(text) to yantra_api;
