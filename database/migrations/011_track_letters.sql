-- A track is shown by its letters, and its problem statements are numbered from them: AI-01, AI-02.

-- The first letter of each word, leaving out small words. A single word gives its first letter, or itself when it is already short capitals, like AI.
create function app.track_letters(p_name text) returns text language plpgsql immutable set search_path = '' as $$
declare w text; v text := ''; n int := 0; one text;
begin
  foreach w in array regexp_split_to_array(coalesce(p_name, ''), '[[:space:]-]+') loop
    w := regexp_replace(w, '[^A-Za-z0-9]', '', 'g');
    continue when w = '' or lower(w) in ('and', 'of', 'the', 'for', 'in', 'on', 'to', 'with', 'a', 'an');
    n := n + 1; one := w; v := v || upper(left(w, 1));
  end loop;
  if n = 1 and one = upper(one) and length(one) <= 4 then return one; end if;
  return coalesce(nullif(left(v, 4), ''), 'PS');
end $$;
revoke all on function app.track_letters(text) from public;
grant execute on function app.track_letters(text) to yantra_api;

-- One past the highest number used with the same letters, so two tracks that share letters never share a code.
create function app.next_statement_code(p_track uuid) returns text language plpgsql set search_path = '' as $$
declare v text := app.track_letters((select name from app.tracks where id = p_track)); n int;
begin
  perform pg_advisory_xact_lock(hashtext('statement codes'));
  select coalesce(max(substr(code, length(v) + 2)::int), 0) + 1 into n from app.statements where code ~ ('^' || v || '-[0-9]{1,6}$');
  return v || '-' || lpad(n::text, greatest(2, length(n::text)), '0');
end $$;
revoke all on function app.next_statement_code(uuid) from public;

-- As before, but a problem statement saved without a code gets the next one. It keeps that code unless it moves to another track.
create or replace function app.save_item(p_kind text, p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid()); was jsonb; now_is jsonb; v_on boolean := coalesce((p->>'published')::boolean, false); v_code text;
begin
  perform app.require_admin();
  if p_kind is null or p_kind not in ('tracks', 'statements', 'timeline', 'faq') then raise exception 'not_found'; end if;
  if p_id is not null then
    execute format('select to_jsonb(t) from app.%I t where id = $1 for update', p_kind) into was using p_id;
    if was is null then raise exception 'not_found'; end if;
  end if;
  case p_kind
    when 'tracks' then
      insert into app.tracks (id, name, summary, position, published)
        values (v_id, btrim(p->>'name'), btrim(coalesce(p->>'summary', '')), (select coalesce(max(position), 0) + 1 from app.tracks), v_on)
        on conflict (id) do update set name = excluded.name, summary = excluded.summary, published = excluded.published;
    when 'statements' then
      v_code := coalesce(nullif(upper(btrim(p->>'code')), ''), case when was->>'track_id' = p->>'track_id' then was->>'code' end, app.next_statement_code((p->>'track_id')::uuid));
      insert into app.statements (id, track_id, code, title, body, position, published)
        values (v_id, (p->>'track_id')::uuid, v_code, btrim(p->>'title'), btrim(p->>'body'), (select coalesce(max(position), 0) + 1 from app.statements), v_on)
        on conflict (id) do update set track_id = excluded.track_id, code = excluded.code, title = excluded.title, body = excluded.body, published = excluded.published;
    when 'timeline' then
      insert into app.timeline (id, title, detail, starts_at, ends_at, published)
        values (v_id, btrim(p->>'title'), btrim(coalesce(p->>'detail', '')), (p->>'starts_at')::timestamptz, (p->>'ends_at')::timestamptz, v_on)
        on conflict (id) do update set title = excluded.title, detail = excluded.detail, starts_at = excluded.starts_at, ends_at = excluded.ends_at, published = excluded.published;
    when 'faq' then
      insert into app.faq (id, question, answer, position, published)
        values (v_id, btrim(p->>'question'), btrim(p->>'answer'), (select coalesce(max(position), 0) + 1 from app.faq), v_on)
        on conflict (id) do update set question = excluded.question, answer = excluded.answer, published = excluded.published;
  end case;
  execute format('select to_jsonb(t) from app.%I t where id = $1', p_kind) into now_is using v_id;
  if was is distinct from now_is then
    perform app.write_log(p_kind || case when was is null then '.added' else '.changed' end, coalesce(now_is->>'name', now_is->>'title', now_is->>'question'), jsonb_build_object('from', was, 'to', now_is));
  end if;
  return v_id;
exception
  when unique_violation then raise exception 'already_used';
  when foreign_key_violation then raise exception 'bad_content';
end $$;
