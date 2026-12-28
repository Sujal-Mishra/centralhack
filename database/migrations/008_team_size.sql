-- Round 0 also refuses a team of more than five. Joining stops at five already; this covers a team changed any other way.
create or replace function app.submit_checked(p_round int, p_description text, p_links jsonb, p_deck text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_round = 0 and (select count(*) from app.members where team_id = (app.my_led_team()).id) > 5 then raise exception 'team_large'; end if;
  v := app.submit(p_round, p_description, p_links);
  update app.submissions set deck = p_deck where round_n = p_round and team_id = (app.my_led_team()).id;
  return v;
end $$;
