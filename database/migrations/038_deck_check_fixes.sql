-- Distinguish missing vs published rounds cleanly, and promote waiting decks when the template check is turned off.
create or replace function app.save_deck_check(p_round int, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r app.rounds; was jsonb; v_waiting record;
begin
  perform app.require_admin();
  select * into r from app.rounds where n = p_round for update;
  if not found then raise exception 'not_found'; end if;
  if r.published_at is not null then raise exception 'already_published'; end if;
  was := r.deck_check;
  if p is not null and (jsonb_typeof(p->'slides') <> 'array' or jsonb_array_length(p->'slides') not between 1 and 40 or length(p::text) > 60000 or coalesce((p->>'most')::int, 0) not between 0 and 200) then raise exception 'bad_content'; end if;
  if p is not null and was ? 'no_panel' then p := p || jsonb_build_object('no_panel', was->'no_panel'); end if;
  update app.rounds set deck_check = p where n = p_round;
  if p is null then
    for v_waiting in
      select x.team_id, x.description, x.links, x.by_id, x.at
      from app.waiting x
      join app.teams t on t.id = x.team_id
      where x.round_n = p_round and x.problems is null and t.deleted_at is null
      order by x.team_id
      for update of t, x
    loop
      insert into app.submissions (team_id, round_n, description, links, by_id, at, deck, problems)
        values (v_waiting.team_id, p_round, v_waiting.description, v_waiting.links, v_waiting.by_id, v_waiting.at, 'unread', null)
        on conflict (round_n, team_id) do update set
          description = excluded.description,
          links = excluded.links,
          by_id = excluded.by_id,
          at = excluded.at,
          deck = excluded.deck,
          problems = excluded.problems;
      delete from app.waiting where round_n = p_round and team_id = v_waiting.team_id;
      if p_round = 0 then
        update app.teams set locked_at = coalesce(locked_at, now()) where id = v_waiting.team_id;
      end if;
    end loop;
  end if;
  -- Those refused earlier are checked again under the new rule, with the time they were sent.
  if coalesce((p->>'accept')::boolean, false) and not coalesce((was->>'accept')::boolean, false) then
    update app.waiting w set problems = null, tried_at = now() - interval '1 minute' where w.round_n = p_round and w.problems is not null and (p_round > 0 or (
      (select count(*) from app.members m where m.team_id = w.team_id) between 2 and 5 and exists (select from app.members m join app.users u on u.id = m.user_id where m.team_id = w.team_id and u.gender = 'woman')));
    if p_round = 0 then update app.teams t set locked_at = coalesce(locked_at, now()) where exists (select from app.waiting w where w.round_n = 0 and w.team_id = t.id and w.problems is null); end if;
    update app.entries e set state = 'active' where e.round_n = p_round and e.state = 'disqualified' and exists (select from app.waiting w where w.round_n = p_round and w.team_id = e.team_id and w.problems is null);
  end if;
  perform app.write_log('round.template_check', p_round::text, jsonb_build_object('before', (select jsonb_agg(s->'name') from jsonb_array_elements(was->'slides') s), 'after', (select jsonb_agg(s->'name') from jsonb_array_elements(p->'slides') s), 'most', p->'most', 'accept', p->'accept', 'no_panel', p->'no_panel'));
  return null;
end $$;

revoke all on function app.save_deck_check(int, jsonb) from public;
grant execute on function app.save_deck_check(int, jsonb) to yantra_api;
