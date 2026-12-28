-- Certificate designs and who may download them, export records, and what the website may call.

create table app.certificates (
  kind          text primary key check (kind in ('participation', 'winner')),
  background_id uuid references app.files,  -- empty: the built-in design
  fields        jsonb not null,
  released_at   timestamptz
);
-- Positions and sizes are in percent of the page: x and y of the field's middle, w its width, size its letter height.
insert into app.certificates (kind, fields) values
  ('participation', '[{"field":"name","x":50,"y":47,"w":76,"size":7.2,"font":"playfair","bold":true,"italic":false,"underline":false,"color":"#141a26","align":"center"},
    {"field":"text","text":"took part in Yantra Central Hack 2027 as a member of team","x":50,"y":57,"w":70,"size":2.7,"font":"montserrat","bold":false,"italic":false,"underline":false,"color":"#3a4354","align":"center"},
    {"field":"team","x":50,"y":63.5,"w":70,"size":4,"font":"montserrat","bold":true,"italic":false,"underline":false,"color":"#141a26","align":"center"},
    {"field":"reg_no","x":50,"y":69.5,"w":40,"size":2.4,"font":"montserrat","bold":false,"italic":false,"underline":false,"color":"#3a4354","align":"center"}]'),
  ('winner', '[{"field":"name","x":50,"y":45,"w":76,"size":7.2,"font":"playfair","bold":true,"italic":false,"underline":false,"color":"#141a26","align":"center"},
    {"field":"text","text":"of team","x":50,"y":53.5,"w":40,"size":2.7,"font":"montserrat","bold":false,"italic":false,"underline":false,"color":"#3a4354","align":"center"},
    {"field":"team","x":50,"y":59,"w":70,"size":4,"font":"montserrat","bold":true,"italic":false,"underline":false,"color":"#141a26","align":"center"},
    {"field":"title","x":50,"y":67,"w":70,"size":4.6,"font":"playfair","bold":true,"italic":true,"underline":false,"color":"#5c6b84","align":"center"},
    {"field":"track","x":50,"y":72.5,"w":70,"size":2.6,"font":"montserrat","bold":false,"italic":false,"underline":false,"color":"#3a4354","align":"center"}]');
alter table app.certificates enable row level security;
create policy admin_reads_all on app.certificates for select to yantra_api using ((select app.my_role()) = 'admin');
grant select on app.certificates to yantra_api;

create function app.save_certificate(p_kind text, p_background uuid, p_fields jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare f jsonb;
begin
  perform app.require_admin();
  if jsonb_typeof(p_fields) is distinct from 'array' or jsonb_array_length(p_fields) not between 1 and 20 then raise exception 'bad_design'; end if;
  for f in select * from jsonb_array_elements(p_fields) loop
    if not coalesce(f->>'field' in ('name', 'reg_no', 'team', 'track', 'title', 'rank', 'statement', 'text') and length(coalesce(f->>'text', '')) <= 200
      and (f->>'x')::numeric between 0 and 100 and (f->>'y')::numeric between 0 and 100 and (f->>'w')::numeric between 2 and 100 and (f->>'size')::numeric between 1 and 30
      and f->>'font' in ('playfair', 'montserrat', 'lora', 'archivo', 'greatvibes') and f->>'color' ~ '^#[0-9a-f]{6}$' and f->>'align' in ('left', 'center', 'right')
      and jsonb_typeof(f->'bold') = 'boolean' and jsonb_typeof(f->'italic') = 'boolean' and jsonb_typeof(f->'underline') = 'boolean', false) then raise exception 'bad_design'; end if;
  end loop;
  if p_background is not null and not exists (select from app.files where id = p_background and type in ('png', 'jpg')) then raise exception 'bad_design'; end if;
  update app.certificates set background_id = p_background, fields = p_fields where kind = p_kind;
  if not found then raise exception 'not_found'; end if;
  perform app.write_log('certificate.saved', p_kind, '{}');
  return null;
end $$;

create function app.release_certificate(p_kind text, p_yes boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin();
  update app.certificates set released_at = case when p_yes then now() end where kind = p_kind;
  if not found then raise exception 'not_found'; end if;
  perform app.write_log(case when p_yes then 'certificate.released' else 'certificate.hidden' end, p_kind, '{}');
  return null;
end $$;

-- Everything needed to draw each certificate I have earned and that has been released.
create function app.my_certificates() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare u app.users; t app.teams; v_base jsonb; v jsonb := '[]';
begin
  select * into u from app.users where id = app.me() and role = 'participant' and blocked_at is null;
  if not found then raise exception 'forbidden'; end if;
  select x.* into t from app.teams x join app.members m on m.team_id = x.id where m.user_id = u.id and x.deleted_at is null;
  if not found then return v; end if;
  select jsonb_build_object('name', app.clean(u.name), 'reg_no', u.reg_no, 'team', t.name, 'track', k.name, 'statement', s.title) into v_base from app.statements s join app.tracks k on k.id = s.track_id where s.id = t.statement_id;
  select v || jsonb_build_object('id', 'participation', 'kind', 'participation', 'data', v_base) into v from app.certificates c
    where c.kind = 'participation' and c.released_at is not null and exists (select from app.entries e join app.rounds r on r.n = e.round_n where e.team_id = t.id and e.round_n = 0 and e.state = 'qualified' and r.published_at is not null);
  v := coalesce(v, '[]');
  select v || coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'kind', 'winner', 'data', v_base || jsonb_build_object('title', w.title, 'rank', w.rank, 'track', coalesce(k.name, 'Overall'))) order by w.track_id nulls first), '[]') into v
    from app.winners w left join app.tracks k on k.id = w.track_id where w.team_id = t.id
      and exists (select from app.certificates where kind = 'winner' and released_at is not null) and exists (select from app.event where winners_released_at is not null);
  return v;
end $$;

-- The design for a certificate, for someone who holds one of that kind or an admin.
create function app.certificate_design(p_kind text) returns table (fields jsonb, background bytea, background_type text) language plpgsql stable security definer set search_path = '' as $$
begin
  if app.my_role() is distinct from 'admin' and not exists (select from jsonb_array_elements(app.my_certificates()) x where x->>'kind' = p_kind) then raise exception 'not_found'; end if;
  return query select c.fields, f.body, f.type from app.certificates c left join app.files f on f.id = c.background_id where c.kind = p_kind;
end $$;

create function app.log_export(p_what text) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_admin();
  perform app.write_log('export.made', p_what, '{}');
  return null;
end $$;

-- ---------------------------------------------------------------- what the website may call

revoke all on all functions in schema app from public;
grant execute on function app.clean(text),
  app.my_team(), app.create_team(text, uuid), app.join_team(text), app.leave_team(), app.remove_member(uuid), app.replace_code(), app.change_statement(uuid), app.submit(int, text, jsonb), app.template_file(int),
  app.add_file(text, text, bytea), app.save_round(int, jsonb), app.save_rubric(int, jsonb), app.apply_deadlines(),
  app.vault_state(), app.set_vault(text, text), app.store_code(text, text), app.reset_password(text, text), app.delete_team(uuid, text, text), app.restore_team(uuid),
  app.save_panel(uuid, int, uuid, text, text, uuid[]), app.delete_panel(uuid), app.distribute(int), app.move_team(int, uuid, uuid, uuid), app.set_marks_open(int, boolean),
  app.judge_view(), app.save_score(uuid, jsonb, text, boolean), app.correct_score(int, uuid, uuid, jsonb, text, text), app.display_view(),
  app.set_qualified(int, uuid[], boolean), app.publish_round(int), app.save_winners(jsonb), app.release_winners(boolean), app.public_winners(), app.check_records(),
  app.save_certificate(text, uuid, jsonb), app.release_certificate(text, boolean), app.my_certificates(), app.certificate_design(text), app.log_export(text)
  to yantra_api;
