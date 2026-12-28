-- Finds the team once. Written the old way, it was looked up again for every submission already stored, so
-- submitting became slower and slower as a deadline came near.
create or replace function app.submit_checked(p_round int, p_description text, p_links jsonb, p_deck text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_team uuid := (app.my_led_team()).id;
begin
  if p_round = 0 and (select count(*) from app.members where team_id = v_team) > 5 then raise exception 'team_large'; end if;
  v := app.submit(p_round, p_description, p_links);
  update app.submissions set deck = p_deck where round_n = p_round and team_id = v_team;
  return v;
end $$;
