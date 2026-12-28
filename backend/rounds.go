package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"path/filepath"
	"strings"
)

// ---- rounds and their teams, for admins

func (a *app) rounds(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select jsonb_agg(jsonb_build_object('n', r.n, 'name', r.name, 'opens_at', r.opens_at, 'closes_at', r.closes_at, 'fields', r.fields, 'disqualify_late', r.disqualify_late, 'submitted_only', r.submitted_only, 'auto_panels', r.auto_panels,
		'note', r.note, 'template_id', r.template_id, 'template', f.name, 'deck_check', r.deck_check, 'marks_open', r.marks_open, 'published_at', r.published_at, 'criteria', b.criteria, 'rubric_used', exists (select from app.scores s where s.round_n = r.n),
		'teams', (select count(*) from app.entries e join app.teams t on t.id = e.team_id where e.round_n = r.n and t.deleted_at is null),
		'submitted', (select count(*) from app.submissions s join app.teams t on t.id = s.team_id where s.round_n = r.n and t.deleted_at is null),
		'waiting', (select count(*) from app.waiting x join app.teams t on t.id = x.team_id where x.round_n = r.n and x.problems is null and t.deleted_at is null),
		'qualified', (select count(*) from app.entries e join app.teams t on t.id = e.team_id where e.round_n = r.n and e.state = 'qualified' and t.deleted_at is null)) order by r.n)
		from app.rounds r left join app.rubrics b on b.round_n = r.n left join (select id, name from app.files) f on f.id = r.template_id`)
}

// body is the request's JSON object as it is; the database function checks every part of it.
func body(r *http.Request) (json.RawMessage, error) {
	var in json.RawMessage
	if err := read(r, &in); err != nil {
		return nil, err
	}
	return in, nil
}

func (a *app) addRound(w http.ResponseWriter, r *http.Request, p who) error {
	in, err := body(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.add_round($1)`, in)
}

func (a *app) saveRound(w http.ResponseWriter, r *http.Request, p who) error {
	return a.onRound(w, r, p, `select app.save_round($1, $2)`)
}
func (a *app) removeRound(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct{ Password, Code string }
	if err := read(r, &in); err != nil {
		return err
	}
	return a.guess(r.Context(), p, func() error {
		return a.shown(w, r, p, `select app.remove_round($1, $2, $3)`, n, in.Password, in.Code)
	})
}
func (a *app) saveNote(w http.ResponseWriter, r *http.Request, p who) error {
	return a.onRound(w, r, p, `select app.save_note($1, $2)`)
}

// addTeam makes a team for students on an admin's behalf.
func (a *app) addTeam(w http.ResponseWriter, r *http.Request, p who) error {
	in, err := body(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select app.add_team($1)`, in)
}
func (a *app) saveRubric(w http.ResponseWriter, r *http.Request, p who) error {
	return a.onRound(w, r, p, `select app.save_rubric($1, $2)`)
}

func (a *app) onRound(w http.ResponseWriter, r *http.Request, p who, sql string) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	in, err := body(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, sql, n, in)
}

func (a *app) marksOpen(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct{ Open *bool }
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Open == nil {
		return fail("bad_request")
	}
	return a.shown(w, r, p, `select app.set_marks_open($1, $2)`, n, *in.Open)
}

func (a *app) publish(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.publish_round($1)`, n)
}

func (a *app) qualify(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		Teams     []string `json:"teams"`
		Qualified *bool    `json:"qualified"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Qualified == nil || !ids(in.Teams) || len(in.Teams) == 0 {
		return fail("bad_request")
	}
	return a.ask(w, r, p, `select app.set_qualified($1, $2::uuid[], $3)`, n, in.Teams, *in.Qualified)
}

func ids(list []string) bool {
	for _, x := range list {
		if !uuid.MatchString(x) {
			return false
		}
	}
	return len(list) <= 5000
}

// allScores gives each team its average in every round it was in, from frozen marks and empty without any, and the average of those. Rounds can have
// different maximums, so for that last one each round counts out of 100.
const allScores = `(select team_id, jsonb_agg(jsonb_build_object('n', n, 'name', name, 'average', average, 'max', most) order by n) as rounds, round(avg(average * 100 / nullif(most, 0)), 2) as overall
	from (select e.team_id, r.n, r.name, round(avg(c.total), 2) as average, (select sum((x->>'max')::numeric) from app.rubrics b, jsonb_array_elements(b.criteria) x where b.round_n = r.n) as most
		from app.entries e join app.rounds r on r.n = e.round_n left join app.scores c on c.team_id = e.team_id and c.round_n = e.round_n and c.frozen_at is not null group by e.team_id, r.n, r.name) y group by team_id)`

func (a *app) roundTeams(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	// A server that was asleep when the deadline passed may not have applied it yet.
	if onVercel {
		if err := a.as(r.Context(), "", func(b *pgx.Batch) { b.Queue(`select app.apply_deadlines()`) }); err != nil {
			return err
		}
	}
	return a.ask(w, r, p, `select coalesce(jsonb_agg(x order by x.name), '[]') from (
		select t.id, t.name, k.id as track_id, k.name as track, s.code || ' ' || s.title as statement, e.state, app.clean(u.name) as lead, coalesce(m.size, 0) as size,
			b.at, left(b.description, 160) as start, coalesce(b.links, '{}') as links, b.deck, w.at as sent_at, coalesce(w.problems, case when w.at is null then b.problems end) as problems, c.average, coalesce(z.rounds, '[]') as scores, z.overall, coalesce(c.marked, 0) as marked, p.name as panel, coalesce(j.judges, 0) as judges
		from app.entries e join app.teams t on t.id = e.team_id join app.users u on u.id = t.lead_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id
		left join (select team_id, count(*) as size from app.members group by team_id) m on m.team_id = t.id
		left join app.submissions b on b.team_id = t.id and b.round_n = e.round_n left join app.waiting w on w.team_id = t.id and w.round_n = e.round_n
		left join (select team_id, round(avg(total), 2) as average, count(*) as marked from app.scores where round_n = $1 and frozen_at is not null group by team_id) c on c.team_id = t.id
		left join `+allScores+` z on z.team_id = t.id
		left join app.allotments a on a.team_id = t.id and a.round_n = e.round_n left join app.panels p on p.id = a.panel_id
		left join (select panel_id, count(*) as judges from app.panel_judges group by panel_id) j on j.panel_id = p.id
		where e.round_n = $1 and t.deleted_at is null) x`, n)
}

func (a *app) team(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select jsonb_build_object('id', t.id, 'name', t.name, 'statement', s.code || ' ' || s.title, 'track', k.name,
		'members', (select jsonb_agg(jsonb_build_object('name', app.clean(u.name), 'email', u.email, 'phone', u.phone, 'reg_no', u.reg_no, 'lead', u.id = t.lead_id) order by u.id <> t.lead_id, u.name) from app.members m join app.users u on u.id = m.user_id where m.team_id = t.id),
		'rounds', (select jsonb_agg(jsonb_build_object('n', r.n, 'name', r.name, 'state', e.state, 'fields', r.fields, 'criteria', q.criteria, 'description', b.description, 'links', coalesce(b.links, '{}'), 'at', b.at, 'unmatched', b.problems,
			'waiting', (select jsonb_build_object('at', w.at, 'links', w.links, 'description', w.description, 'problems', w.problems) from app.waiting w where w.team_id = t.id and w.round_n = r.n),
			'scores', (select coalesce(jsonb_agg(jsonb_build_object('judge_id', c.judge_id, 'judge', coalesce(nullif(u.name, ''), u.email), 'marks', c.marks, 'total', c.total, 'comment', c.comment, 'frozen', c.frozen_at is not null, 'earlier', c.earlier) order by u.email), '[]')
				from app.scores c join app.users u on u.id = c.judge_id where c.team_id = t.id and c.round_n = r.n)) order by r.n)
			from app.entries e join app.rounds r on r.n = e.round_n left join app.rubrics q on q.round_n = r.n left join app.submissions b on b.team_id = t.id and b.round_n = r.n where e.team_id = t.id))
		from app.teams t join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id where t.id = $1 and t.deleted_at is null
		union all select '{"error": "not_found"}' limit 1`, id)
}

func (a *app) deletedTeams(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'deleted_at', deleted_at) order by deleted_at desc), '[]') from app.teams where deleted_at is not null`)
}

func (a *app) restoreTeam(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.restore_team($1)`, id)
}

// ---- files. Checked by what they contain, not by their name.

const maxFile = 15 << 20

func (a *app) upload(w http.ResponseWriter, r *http.Request, p who) error {
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return fail("file_large")
	}
	name := strings.Map(func(c rune) rune {
		if c < 32 || strings.ContainsRune(`/\:*?"<>|`, c) {
			return -1
		}
		return c
	}, filepath.Base(r.URL.Query().Get("name")))
	var kind string
	switch {
	case isSlides(b):
		kind = "pptx"
	case bytes.HasPrefix(b, []byte("%PDF-")):
		kind = "pdf"
	default:
		if b, err = plainImage(b); err != nil {
			return err
		}
		kind = "jpg"
	}
	stem := []rune(strings.TrimSuffix(name, filepath.Ext(name)))
	name = strings.TrimSpace(string(stem[:min(len(stem), 100)]))
	if name == "" || name == "." {
		name = "file"
	}
	return a.ask(w, r, p, `select app.add_file($1, $2, $3)`, name+"."+kind, kind, b)
}

func isSlides(b []byte) bool {
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return false
	}
	slides := false
	for _, f := range z.File {
		if strings.Contains(strings.ToLower(f.Name), "vbaproject") {
			return false // macros
		}
		slides = slides || f.Name == "ppt/presentation.xml"
	}
	return slides
}

// plainImage redraws a picture as a plain JPEG, which leaves behind anything hidden in the original file.
func plainImage(b []byte) ([]byte, error) {
	c, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil {
		return nil, fail("bad_file")
	}
	if c.Width > 5000 || c.Height > 5000 || c.Width < 600 || c.Height < 400 {
		return nil, fail("image_size")
	}
	src, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, fail("bad_file")
	}
	flat := image.NewRGBA(image.Rect(0, 0, c.Width, c.Height))
	draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, src.Bounds().Min, draw.Over)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, flat, &jpeg.Options{Quality: 93}); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// ---- winners

func (a *app) winners(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select jsonb_build_object('released', (select winners_released_at from app.event),
		'winners', (select coalesce(jsonb_agg(jsonb_build_object('track', w.track_id, 'rank', w.rank, 'title', w.title, 'team', w.team_id) order by w.track_id nulls first, w.rank), '[]') from app.winners w),
		'round', (select max(round_n) from app.finalists()),
		'teams', (select coalesce(jsonb_agg(x order by x.average desc nulls last, x.name), '[]') from (select t.id, t.name, s.track_id, k.name as track, s.code || ' ' || s.title as statement, coalesce(z.rounds, '[]') as scores, z.overall,
			(select round(avg(c.total), 2) from app.scores c where c.team_id = t.id and c.frozen_at is not null and c.round_n = f.round_n) as average
			from app.finalists() f join app.teams t on t.id = f.team_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id left join `+allScores+` z on z.team_id = t.id) x))`)
}

func (a *app) saveWinners(w http.ResponseWriter, r *http.Request, p who) error {
	in, err := body(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.save_finalists($1)`, in)
}

func (a *app) releaseWinners(w http.ResponseWriter, r *http.Request, p who) error {
	yes, err := released(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.release_winners($1)`, yes)
}

func released(r *http.Request) (bool, error) {
	var in struct{ Released *bool }
	if err := read(r, &in); err != nil {
		return false, err
	}
	if in.Released == nil {
		return false, fail("bad_request")
	}
	return *in.Released, nil
}

func (a *app) checkRecords(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.check_records()`)
}
