-- Saves tracks and problem statements read from one Excel file, all of them or none. Each one goes through save_item, so the same rules and log apply.
-- A statement names its track, because that track may be new in the same file. Nothing is ever deleted here.
create function app.save_sheet(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare x jsonb; v_track uuid; v_id uuid;
begin
  perform app.require_admin();
  if jsonb_array_length(p->'tracks') + jsonb_array_length(p->'statements') > 1000 then raise exception 'bad_request'; end if;
  perform pg_advisory_xact_lock(hashtext('statement codes'));   -- two admins sending files at once take turns
  for x in select value from jsonb_array_elements(p->'tracks') loop
    perform app.save_item('tracks', nullif(x->>'id', '')::uuid, x);
  end loop;
  for x in select value from jsonb_array_elements(p->'statements') loop
    select t.id into v_track from app.tracks t where lower(t.name) = lower(x->>'track');
    if v_track is null then raise exception 'bad_content'; end if;
    v_id := nullif(x->>'id', '')::uuid;
    if v_id is null and exists (select from app.statements s where s.track_id = v_track and lower(s.title) = lower(x->>'title')) then raise exception 'already_used'; end if;
    perform app.save_item('statements', v_id, x || jsonb_build_object('track_id', v_track));
  end loop;
end $$;
revoke all on function app.save_sheet(jsonb) from public;
grant execute on function app.save_sheet(jsonb) to yantra_api;
