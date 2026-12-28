-- The template check: which slides a round's presentation must have, and how each submission fared.
alter table app.rounds add column deck_check jsonb;
alter table app.submissions add column deck text check (deck in ('followed', 'unread'));

create function app.file_body(p_id uuid) returns bytea language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_admin();
  return (select body from app.files where id = p_id and type = 'pptx');
end $$;

create function app.save_deck_check(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  select deck_check into was from app.rounds where n = p_round and published_at is null for update;
  if not found then raise exception 'round_published'; end if;
  if p is not null and (jsonb_typeof(p->'slides') <> 'array' or jsonb_array_length(p->'slides') not between 1 and 40 or length(p::text) > 60000 or (p->>'most')::int not between 1 and 200) then raise exception 'bad_content'; end if;
  update app.rounds set deck_check = p where n = p_round;
  perform app.write_log('round.template_check', p_round::text, jsonb_build_object('before', (select jsonb_agg(s->'name') from jsonb_array_elements(was->'slides') s), 'after', (select jsonb_agg(s->'name') from jsonb_array_elements(p->'slides') s), 'most', p->'most'));
  return null;
end $$;

-- The check of a round I am in, or any round for an admin.
create function app.deck_check(p_round int) returns jsonb language sql stable security definer set search_path = '' as $$
  select r.deck_check || jsonb_build_object('field', (select f->>'key' from jsonb_array_elements(r.fields) with ordinality x(f, i) where f->>'kind' = 'drive' order by i limit 1)) from app.rounds r where r.n = p_round and (app.my_role() = 'admin' or (app.round_visible(r.n) and exists (
    select from app.entries e join app.members m on m.team_id = e.team_id join app.teams t on t.id = e.team_id where e.round_n = r.n and m.user_id = app.me() and t.deleted_at is null)))
$$;

create function app.submit_checked(p_round int, p_description text, p_links jsonb, p_deck text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  v := app.submit(p_round, p_description, p_links);
  update app.submissions set deck = p_deck where round_n = p_round and team_id = (app.my_led_team()).id;
  return v;
end $$;

-- What my_team says, with the slides each round asks for.
create function app.my_team_page() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when x.v->'team' = 'null' then x.v else jsonb_set(x.v, '{team,rounds}', coalesce((select jsonb_agg(r || jsonb_build_object('deck',
    (select jsonb_build_object('slides', (select jsonb_agg(s->'name') from jsonb_array_elements(d.deck_check->'slides') s), 'most', d.deck_check->'most', 'field', app.deck_check(d.n)->'field') from app.rounds d where d.n = (r->>'n')::int and d.deck_check is not null)) order by i)
    from jsonb_array_elements(x.v->'team'->'rounds') with ordinality y(r, i)), '[]')) end from (select app.my_team() as v) x
$$;

revoke all on function app.my_team_page(), app.file_body(uuid), app.save_deck_check(int, jsonb), app.deck_check(int), app.submit_checked(int, text, jsonb, text) from public;
grant execute on function app.my_team_page(), app.file_body(uuid), app.save_deck_check(int, jsonb), app.deck_check(int), app.submit_checked(int, text, jsonb, text) to yantra_api;
