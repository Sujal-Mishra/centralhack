-- Round 0's description needs 100 to 300 words, down from 200.
create or replace function app.submit(p_round int, p_description text, p_links jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t app.teams := app.my_led_team(); r app.rounds; f jsonb; v_links jsonb := '{}'; v_url text; v_text text := btrim(coalesce(p_description, '')); v_words int;
begin
  select * into r from app.rounds where n = p_round for share;
  if not found or not app.round_visible(p_round) or not exists (select from app.entries where team_id = t.id and round_n = p_round) then raise exception 'not_in_round'; end if;
  if r.opens_at is null or clock_timestamp() < r.opens_at then raise exception 'round_not_open'; end if;
  if clock_timestamp() >= r.closes_at then raise exception 'round_closed'; end if;
  if not exists (select from app.entries where team_id = t.id and round_n = p_round and state = 'active') then raise exception 'round_closed'; end if;
  if length(v_text) > 6000 then raise exception 'bad_content'; end if;
  if p_round = 0 then
    if (select count(*) from app.members where team_id = t.id) < 2 then raise exception 'team_small'; end if;
    if not exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id and u.gender = 'woman') then raise exception 'team_woman'; end if;
    v_words := (select count(*) from regexp_split_to_table(v_text, '\s+') w where w <> '');
    if v_words not between 100 and 300 then raise exception 'word_count'; end if;
  end if;
  for f in select * from jsonb_array_elements(r.fields) loop
    v_url := btrim(coalesce(p_links->>(f->>'key'), ''));
    if v_url = '' then
      if (f->>'required')::boolean then raise exception 'missing_link'; end if;
    elsif app.link_ok(f->>'kind', v_url) then v_links := v_links || jsonb_build_object(f->>'key', v_url);
    else raise exception 'bad_link'; end if;
  end loop;
  insert into app.submissions (team_id, round_n, description, links, by_id) values (t.id, p_round, v_text, v_links, app.me())
    on conflict (round_n, team_id) do update set description = excluded.description, links = excluded.links, by_id = excluded.by_id, at = now();
  if p_round = 0 then update app.teams set locked_at = coalesce(locked_at, now()) where id = t.id; end if;
  return null;
end $$;
