package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---- panels

func (a *app) panels(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select jsonb_build_object(
		'submitted_only', (select submitted_only from app.rounds where n = $1), 'auto', (select submitted_only and (auto_panels or marks_open) from app.rounds where n = $1), 'no_panel', (select coalesce((deck_check->>'no_panel')::boolean, false) from app.rounds where n = $1),
		'checked', (select deck_check is not null from app.rounds where n = $1),
		'panels', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'room', p.room, 'track_id', p.track_id,
			'judges', (select coalesce(jsonb_agg(jsonb_build_object('name', x->>'name', 'email', coalesce((select u.email from app.users u where u.id = (x->>'judge')::uuid), '')) order by i), '[]') from jsonb_array_elements(p.people) with ordinality y(x, i)),
			'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'code', t.code, 'track_id', s.track_id, 'sent', exists (select from app.submissions b where b.team_id = t.id and b.round_n = $1), 'wrong', exists (select from app.submissions b where b.team_id = t.id and b.round_n = $1 and b.deck = 'wrong'), 'held', (select case when w.problems is null then 'checking' else 'refused' end from app.waiting w where w.team_id = t.id and w.round_n = $1), 'done', a.done_at is not null, 'started', exists (select from app.scores c where c.team_id = t.id and c.round_n = $1)) order by a.position), '[]')
				from app.allotments a join app.teams t on t.id = a.team_id join app.statements s on s.id = t.statement_id where a.panel_id = p.id and t.deleted_at is null)) order by k.position, k.name, p.name), '[]')
			from app.panels p join app.tracks k on k.id = p.track_id where p.round_n = $1),
		'unplaced', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'code', t.code, 'track_id', s.track_id, 'sent', exists (select from app.submissions b where b.team_id = t.id and b.round_n = $1), 'wrong', exists (select from app.submissions b where b.team_id = t.id and b.round_n = $1 and b.deck = 'wrong'), 'held', (select case when w.problems is null then 'checking' else 'refused' end from app.waiting w where w.team_id = t.id and w.round_n = $1)) order by t.name), '[]') from app.entries e join app.teams t on t.id = e.team_id join app.statements s on s.id = t.statement_id
			where e.round_n = $1 and e.state = 'active' and t.deleted_at is null and not exists (select from app.allotments a where a.round_n = $1 and a.team_id = t.id)),
		'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'code', t.code, 'track', k.name, 'state', e.state, 'sent', b.team_id is not null, 'wrong', b.deck is not distinct from 'wrong', 'held', case when w.team_id is null then null when w.problems is null then 'checking' else 'refused' end, 'panel', p.name, 'done', a.done_at is not null,
			'started', exists (select from app.scores c where c.team_id = t.id and c.round_n = $1)) order by t.name), '[]')
			from app.entries e join app.teams t on t.id = e.team_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id
			left join app.submissions b on b.team_id = t.id and b.round_n = $1 left join app.waiting w on w.team_id = t.id and w.round_n = $1
			left join app.allotments a on a.team_id = t.id and a.round_n = $1 left join app.panels p on p.id = a.panel_id where e.round_n = $1 and t.deleted_at is null),
		'judges', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', coalesce(nullif(name, ''), email), 'email', email) order by email), '[]') from app.users where role = 'judge' and blocked_at is null))`, n)
}

type panelIn struct {
	Track  string    `json:"track_id"`
	Name   string    `json:"name"`
	Room   string    `json:"room"`
	Judges []judgeIn `json:"judges"`
}

// judgeIn is a judge on a panel: a name now, and a login now or later.
type judgeIn struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

func (a *app) addPanel(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	return a.panel(w, r, p, nil, n)
}

func (a *app) savePanel(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.panel(w, r, p, &id, 0)
}

func (a *app) panel(w http.ResponseWriter, r *http.Request, p who, id *string, n int) error {
	var in panelIn
	if err := read(r, &in); err != nil {
		return err
	}
	if !uuid.MatchString(in.Track) {
		return fail("bad_content")
	}
	if in.Judges == nil {
		in.Judges = []judgeIn{}
	}
	return a.shown(w, r, p, `select app.save_panel_people($1, $2, $3, $4, $5, $6)`, id, n, in.Track, in.Name, in.Room, in.Judges)
}

func (a *app) deletePanel(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.delete_panel($1)`, id)
}

func (a *app) distribute(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	return a.shown(w, r, p, `select app.distribute($1)`, n)
}

// autoPanels switches whether only teams that have submitted are on panels, and join one by themselves.
func (a *app) autoPanels(w http.ResponseWriter, r *http.Request, p who) error {
	return a.onOff(w, r, p, `select app.set_auto_panels($1, $2)`)
}

// unmatchedApart switches whether teams whose presentation does not match the template are kept off the panels.
func (a *app) unmatchedApart(w http.ResponseWriter, r *http.Request, p who) error {
	return a.onOff(w, r, p, `select app.set_no_panel($1, $2)`)
}

func (a *app) onOff(w http.ResponseWriter, r *http.Request, p who, sql string) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct{ On *bool }
	if err := read(r, &in); err != nil {
		return err
	}
	if in.On == nil {
		return fail("bad_request")
	}
	return a.shown(w, r, p, sql, n, *in.On)
}

func (a *app) moveTeam(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		Team          string
		Panel, Before *string
	}
	if err := read(r, &in); err != nil {
		return err
	}
	for _, x := range []*string{&in.Team, in.Panel, in.Before} {
		if x != nil && !uuid.MatchString(*x) {
			return fail("bad_request")
		}
	}
	return a.shown(w, r, p, `select app.move_team($1, $2, $3, $4)`, n, in.Team, in.Panel, in.Before)
}

// ---- marks

func (a *app) judge(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.judge_view()`)
}

type scoreIn struct {
	Team     string          `json:"team"`
	Marks    json.RawMessage `json:"marks"`
	Comment  string          `json:"comment"`
	Save     bool            `json:"save"`
	Round    int             `json:"round"`
	Judge    string          `json:"judge"`
	Password string          `json:"password"`
}

func (a *app) saveScore(w http.ResponseWriter, r *http.Request, p who) error {
	var in scoreIn
	if err := read(r, &in); err != nil {
		return err
	}
	if !uuid.MatchString(in.Team) || len(in.Marks) == 0 {
		return fail("bad_request")
	}
	run := a.ask
	if in.Save { // a finished team moves the screens on; a draft does not
		run = a.shown
	}
	return run(w, r, p, `select app.save_score($1, $2, $3, $4)`, in.Team, in.Marks, in.Comment, in.Save)
}

// enterScore saves marks that an admin enters for a judge. Frozen marks need the correction password instead.
func (a *app) enterScore(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		Team, Judge, Comment string
		Marks                json.RawMessage
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if !uuid.MatchString(in.Team) || !uuid.MatchString(in.Judge) || len(in.Marks) == 0 {
		return fail("bad_request")
	}
	return a.shown(w, r, p, `select app.enter_score($1, $2, $3, $4, $5)`, n, in.Team, in.Judge, in.Marks, in.Comment)
}

// freezeFor freezes the marks of one judge, or of every judge in the round.
func (a *app) freezeFor(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct{ Judge *string }
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Judge != nil && !uuid.MatchString(*in.Judge) {
		return fail("bad_request")
	}
	return a.ask(w, r, p, `select app.freeze_marks_for($1, $2)`, n, in.Judge)
}

func (a *app) freezeMarks(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.freeze_marks()`)
}

// progress shows how far every judge is with every team of a round.
func (a *app) progress(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'room', p.room, 'track', k.name,
		'judges', (select coalesce(jsonb_agg(jsonb_build_object('id', x->>'judge', 'name', x->>'name') order by i), '[]') from jsonb_array_elements(p.people) with ordinality y(x, i)),
		'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'done', a.done_at is not null,
			'marks', (select coalesce(jsonb_object_agg(c.judge_id, jsonb_build_object('state', case when c.frozen_at is not null then 'frozen' when c.saved_at is not null then 'saved' else 'started' end, 'total', c.total)), '{}') from app.scores c where c.team_id = t.id and c.round_n = $1)) order by a.position), '[]')
			from app.allotments a join app.teams t on t.id = a.team_id where a.panel_id = p.id and t.deleted_at is null)) order by k.position, k.name, p.name), '[]')
		from app.panels p join app.tracks k on k.id = p.track_id where p.round_n = $1`, n)
}

func (a *app) correctScore(w http.ResponseWriter, r *http.Request, p who) error {
	var in scoreIn
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Judge == "" {
		in.Judge = p.ID
	}
	if !uuid.MatchString(in.Team) || !uuid.MatchString(in.Judge) || len(in.Marks) == 0 {
		return fail("bad_request")
	}
	return a.guess(r.Context(), p, func() error {
		return a.ask(w, r, p, `select app.correct_score($1, $2, $3, $4, $5, $6)`, in.Round, in.Team, in.Judge, in.Marks, in.Comment, in.Password)
	})
}

// ---- live screens

const liveChannel = "live"

// hub wakes every open screen when something they show has changed.
type hub struct {
	mu   sync.Mutex
	wait chan struct{}
	end  chan struct{} // closed when the server is stopping
}

func newHub() *hub { return &hub{wait: make(chan struct{}), end: make(chan struct{})} }

func (h *hub) next() <-chan struct{} { h.mu.Lock(); defer h.mu.Unlock(); return h.wait }
func (h *hub) wake()                 { h.mu.Lock(); close(h.wait); h.wait = make(chan struct{}); h.mu.Unlock() }

// announce tells the screens on this copy of the server, and through Redis those on the others.
func (a *app) announce(ctx context.Context) {
	a.hub.wake()
	if a.limit.up() {
		a.cache.Publish(ctx, liveChannel, "")
	}
}

func (a *app) listen(ctx context.Context) {
	for {
		sub := a.cache.Subscribe(ctx, liveChannel)
		ch := sub.Channel()
		for open := true; open; {
			select {
			case <-ctx.Done():
				sub.Close()
				return
			case _, ok := <-ch:
				if !ok {
					open = false
					break
				}
				a.hub.wake()
			}
		}
		sub.Close()
		slog.Warn("live pubsub closed; re-subscribing")
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

// live keeps a connection open and sends the panels whenever they change. The person's access is checked again
// on every read, and the connection is renewed every ten minutes so an ended session stops too.
func (a *app) live(w http.ResponseWriter, r *http.Request, p who) error {
	c := http.NewResponseController(w)
	var last []byte
	started := false
	renew := 10 * time.Minute
	if onVercel {
		renew = 4 * time.Minute // it ends any request at five
	}
	stop := time.After(renew)
	for {
		changed := a.hub.next()
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		view, err := a.one(ctx, p.ID, `select app.display_view()`)
		cancel()
		if err != nil {
			if started {
				return nil // the browser connects again by itself and is told why, if it is refused
			}
			return err
		}
		if !started {
			w.Header().Set("Content-Type", "text/event-stream")
			started = true
		}
		c.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if bytes.Equal(view, last) {
			w.Write([]byte(":\n\n")) // still here
		} else {
			w.Write([]byte("retry: 2000\ndata: "))
			w.Write(view)
			w.Write([]byte("\n\n"))
			last = view
		}
		if c.Flush() != nil {
			return nil
		}
		select {
		case <-changed:
		case <-time.After(3 * time.Second): // also covers a lost message
		case <-stop:
			return nil
		case <-a.hub.end:
			return nil
		case <-r.Context().Done():
			return nil
		}
	}
}

// deadlines applies "missing the deadline disqualifies" soon after each deadline passes.
func (a *app) deadlines(ctx context.Context) {
	for {
		a.as(ctx, "", func(b *pgx.Batch) { b.Queue(`select app.apply_deadlines()`) })
		select {
		case <-ctx.Done():
			return
		case <-time.After(30 * time.Second):
		}
	}
}
