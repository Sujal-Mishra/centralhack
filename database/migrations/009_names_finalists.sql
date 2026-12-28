-- Judges are written down by name when a panel is made. Each name gets its login then or later.
alter table app.panels add column people jsonb not null default '[]';
update app.panels p set people = (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(nullif(u.name, ''), u.email), 'judge', u.id)), '[]') from app.panel_judges j join app.users u on u.id = j.judge_id where j.panel_id = p.id);

create function app.save_panel_people(p_panel uuid, p_round int, p_track uuid, p_name text, p_room text, p_people jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare x jsonb; u app.users; v_ids uuid[] := '{}'; v_people jsonb := '[]'; v_name text; v_email text; v_round int := coalesce((select round_n from app.panels where id = p_panel), p_round);
begin
  perform app.require_admin();
  if jsonb_typeof(p_people) is distinct from 'array' or jsonb_array_length(p_people) > 20 then raise exception 'bad_content'; end if;
  for x in select * from jsonb_array_elements(p_people) loop
    v_name := regexp_replace(btrim(coalesce(x->>'name', '')), '\s+', ' ', 'g'); v_email := lower(btrim(coalesce(x->>'email', '')));
    if length(v_name) not between 1 and 80 then raise exception 'judge_name'; end if;
    u := null;
    if v_email <> '' then
      select * into u from app.users where email = v_email;
      if not found then
        perform app.set_role(v_email, 'judge');
        select * into u from app.users where email = v_email;
      end if;
      if u.role <> 'judge' then raise exception 'judge_other_role'; end if;
      if u.id = any (v_ids) then raise exception 'judge_twice'; end if;
      v_ids := v_ids || u.id;
    end if;
    v_people := v_people || jsonb_build_object('name', v_name, 'judge', u.id);
  end loop;
  perform app.save_panel(p_panel, v_round, p_track, p_name, p_room, v_ids);
  update app.panels set people = v_people where round_n = v_round and name = btrim(p_name);
  return null;
end $$;

-- Winners come only from the last round reached: the teams qualified in it or, while nobody is, the teams taking part in it.
create function app.finalists() returns table (team_id uuid, round_n int) language sql stable security definer set search_path = '' as $$
  with live as (select e.* from app.entries e join app.teams t on t.id = e.team_id where t.deleted_at is null and app.my_role() = 'admin'),
    final as (select * from live where round_n = (select max(round_n) from live))
  select f.team_id, f.round_n from final f where f.state = 'qualified' or (f.state = 'active' and not exists (select from final where state = 'qualified'))
$$;

create function app.save_finalists(p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin();
  if jsonb_typeof(p) = 'array' and exists (select from jsonb_array_elements(p) w where (w->>'team')::uuid not in (select team_id from app.finalists())) then raise exception 'not_finalist'; end if;
  return app.save_winners(p);
end $$;

revoke all on function app.save_panel_people(uuid, int, uuid, text, text, jsonb), app.finalists(), app.save_finalists(jsonb) from public;
grant execute on function app.save_panel_people(uuid, int, uuid, text, text, jsonb), app.finalists(), app.save_finalists(jsonb) to yantra_api;
revoke execute on function app.save_panel(uuid, int, uuid, text, text, uuid[]), app.save_winners(jsonb), app.submit(int, text, jsonb) from yantra_api;
