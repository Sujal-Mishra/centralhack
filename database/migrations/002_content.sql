-- What the public pages show: tracks, problem statements, timeline, questions and the top bar.
-- Anything with published = false is visible only to admins; the policies below enforce that.

create table app.tracks (
  id        uuid primary key default gen_random_uuid(),
  name      text not null check (length(name) between 1 and 60),
  summary   text not null default '' check (length(summary) <= 400),
  position  int not null default 0,
  published boolean not null default false
);
create unique index on app.tracks (lower(name));

create table app.statements (
  id        uuid primary key default gen_random_uuid(),
  track_id  uuid not null references app.tracks on delete restrict,
  code      text not null unique check (code ~ '^[A-Z0-9-]{1,12}$'),
  title     text not null check (length(title) between 1 and 160),
  body      text not null check (length(body) between 1 and 6000),
  position  int not null default 0,
  published boolean not null default false
);
create index on app.statements (track_id);

create table app.timeline (
  id        uuid primary key default gen_random_uuid(),
  title     text not null check (length(title) between 1 and 100),
  detail    text not null default '' check (length(detail) <= 400),
  starts_at timestamptz not null,
  ends_at   timestamptz check (ends_at >= starts_at),
  published boolean not null default false
);

create table app.faq (
  id        uuid primary key default gen_random_uuid(),
  question  text not null check (length(question) between 1 and 200),
  answer    text not null check (length(answer) between 1 and 2000),
  position  int not null default 0,
  published boolean not null default false
);

alter table app.event
  add column registration_opens_at  timestamptz,
  add column registration_closes_at timestamptz,
  add column open_text   text not null default '' check (length(open_text) <= 300),
  add column closed_text text not null default '' check (length(closed_text) <= 300),
  add column bar_text text not null default '' check (length(bar_text) <= 300),
  add column bar_on   boolean not null default false,
  add constraint registration_order check (registration_closes_at > registration_opens_at);

alter table app.tracks     enable row level security;
alter table app.statements enable row level security;
alter table app.timeline   enable row level security;
alter table app.faq        enable row level security;
create policy published on app.tracks     for select to yantra_api using (published);
create policy published on app.statements for select to yantra_api using (published and exists (select from app.tracks t where t.id = track_id and t.published));
create policy published on app.timeline   for select to yantra_api using (published);
create policy published on app.faq        for select to yantra_api using (published);
create policy admin_reads_all on app.tracks     for select to yantra_api using ((select app.my_role()) = 'admin');
create policy admin_reads_all on app.statements for select to yantra_api using ((select app.my_role()) = 'admin');
create policy admin_reads_all on app.timeline   for select to yantra_api using ((select app.my_role()) = 'admin');
create policy admin_reads_all on app.faq        for select to yantra_api using ((select app.my_role()) = 'admin');
grant select on app.tracks, app.statements, app.timeline, app.faq to yantra_api;

create function app.save_event(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  select to_jsonb(e) - 'id' - 'round0_opens_at' into was from app.event e for update;
  update app.event set registration_opens_at = (p->>'registration_opens_at')::timestamptz, registration_closes_at = (p->>'registration_closes_at')::timestamptz,
    open_text = btrim(coalesce(p->>'open_text', '')), closed_text = btrim(coalesce(p->>'closed_text', '')), bar_text = btrim(coalesce(p->>'bar_text', '')), bar_on = coalesce((p->>'bar_on')::boolean, false);
  perform app.write_log('event.saved', 'Registration dates and top bar', jsonb_build_object('from', was, 'to', (select to_jsonb(e) - 'id' - 'round0_opens_at' from app.event e)));
end $$;

-- Adds an item when p_id is null, otherwise changes that one. The log keeps the text before and after.
create function app.save_item(p_kind text, p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid()); was jsonb; now_is jsonb; v_on boolean := coalesce((p->>'published')::boolean, false);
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
      insert into app.statements (id, track_id, code, title, body, position, published)
        values (v_id, (p->>'track_id')::uuid, upper(btrim(p->>'code')), btrim(p->>'title'), btrim(p->>'body'), (select coalesce(max(position), 0) + 1 from app.statements), v_on)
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

create function app.delete_item(p_kind text, p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare was jsonb;
begin
  perform app.require_admin();
  if p_kind is null or p_kind not in ('tracks', 'statements', 'timeline', 'faq') then raise exception 'not_found'; end if;
  execute format('delete from app.%I t where id = $1 returning to_jsonb(t)', p_kind) into was using p_id;
  if was is null then raise exception 'not_found'; end if;
  perform app.write_log(p_kind || '.deleted', coalesce(was->>'name', was->>'title', was->>'question'), jsonb_build_object('from', was, 'to', null));
exception when foreign_key_violation then raise exception 'in_use';
end $$;

create function app.order_items(p_kind text, p_ids uuid[]) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin();
  if p_kind is null or p_kind not in ('tracks', 'statements', 'faq') then raise exception 'not_found'; end if;
  execute format('update app.%I t set position = o.n from unnest($1) with ordinality o(id, n) where t.id = o.id', p_kind) using p_ids;
  perform app.write_log(p_kind || '.reordered', cardinality(p_ids) || ' items', '{}');
end $$;

revoke all on function app.save_event(jsonb), app.save_item(text, uuid, jsonb), app.delete_item(text, uuid), app.order_items(text, uuid[]) from public;
grant execute on function app.save_event(jsonb), app.save_item(text, uuid, jsonb), app.delete_item(text, uuid), app.order_items(text, uuid[]) to yantra_api;
