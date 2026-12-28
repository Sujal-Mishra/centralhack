-- The template check can have no limit on how many slides a presentation has. 0 means no limit, and rounds that are not
-- finished start with that.
create or replace function app.save_deck_check(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  select deck_check into was from app.rounds where n = p_round and published_at is null for update;
  if not found then raise exception 'round_published'; end if;
  if p is not null and (jsonb_typeof(p->'slides') <> 'array' or jsonb_array_length(p->'slides') not between 1 and 40 or length(p::text) > 60000 or coalesce((p->>'most')::int, 0) not between 0 and 200) then raise exception 'bad_content'; end if;
  update app.rounds set deck_check = p where n = p_round;
  perform app.write_log('round.template_check', p_round::text, jsonb_build_object('before', (select jsonb_agg(s->'name') from jsonb_array_elements(was->'slides') s), 'after', (select jsonb_agg(s->'name') from jsonb_array_elements(p->'slides') s), 'most', p->'most'));
  return null;
end $$;

update app.rounds set deck_check = jsonb_set(deck_check, '{most}', '0') where deck_check is not null and published_at is null;
