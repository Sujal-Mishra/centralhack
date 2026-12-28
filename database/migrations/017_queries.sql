-- People to ask, shown in the footer: [{"name": "", "phone": "", "email": ""}].
alter table app.event add column queries jsonb not null default '[]';

create or replace function app.save_event(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare was jsonb; q jsonb; list jsonb := '[]'; v_name text; v_phone text; v_email text;
begin
  perform app.require_admin();
  select to_jsonb(e) - 'id' - 'round0_opens_at' into was from app.event e for update;
  if coalesce(jsonb_typeof(p->'queries'), 'null') = 'null' then list := was->'queries'; -- not mentioned: stays as it is
  elsif jsonb_typeof(p->'queries') <> 'array' or jsonb_array_length(p->'queries') > 6 then raise exception 'bad_query';
  else
    for q in select * from jsonb_array_elements(p->'queries') loop
      v_name := btrim(coalesce(q->>'name', '')); v_phone := btrim(coalesce(q->>'phone', '')); v_email := lower(btrim(coalesce(q->>'email', '')));
      if length(v_name) not between 1 and 80 or v_phone || v_email = '' or v_phone !~ '^(\+?[0-9][0-9 -]{5,18}[0-9])?$' or length(v_email) > 120
        or v_email !~ '^([a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+)?$' then raise exception 'bad_query'; end if;
      list := list || jsonb_build_object('name', v_name, 'phone', v_phone, 'email', v_email);
    end loop;
  end if;
  update app.event set registration_opens_at = (p->>'registration_opens_at')::timestamptz, registration_closes_at = (p->>'registration_closes_at')::timestamptz,
    open_text = btrim(coalesce(p->>'open_text', '')), closed_text = btrim(coalesce(p->>'closed_text', '')), bar_text = btrim(coalesce(p->>'bar_text', '')), bar_on = coalesce((p->>'bar_on')::boolean, false), queries = list;
  perform app.write_log('event.saved', 'Registration, top bar and queries', jsonb_build_object('from', was, 'to', (select to_jsonb(e) - 'id' - 'round0_opens_at' from app.event e)));
end $$;
