-- Judges get their teams and their own marks, and nothing that teams sent or that was said in earlier rounds.
create or replace function app.judge_view() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r app.rounds; p app.panels;
begin
  if app.my_role() is distinct from 'judge' then raise exception 'forbidden'; end if;
  select * into r from app.rounds where marks_open order by n desc limit 1;
  if not found then return jsonb_build_object('round', null); end if;
  select x.* into p from app.panels x join app.panel_judges j on j.panel_id = x.id where j.judge_id = app.me() and j.round_n = r.n;
  if not found then return jsonb_build_object('round', r.name, 'panel', null); end if;
  return jsonb_build_object('round', r.name, 'n', r.n, 'panel', p.name, 'room', p.room, 'track', (select name from app.tracks where id = p.track_id),
    'criteria', (select criteria from app.rubrics where round_n = r.n),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'code', case when app.team_locked(t) then t.code end, 'done', a.done_at is not null, 'statement', s.code || ' ' || s.title,
        'members', (select jsonb_agg(app.clean(u.name) order by u.id <> t.lead_id, u.name) from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
        'mine', (select jsonb_build_object('marks', c.marks, 'comment', c.comment, 'saved', c.saved_at is not null, 'frozen', c.frozen_at is not null, 'admin_at', c.admin_at) from app.scores c where c.team_id = t.id and c.round_n = r.n and c.judge_id = app.me())) order by a.position), '[]')
      from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null));
end $$;
