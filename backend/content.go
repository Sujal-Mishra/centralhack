package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

type event struct {
	Opens      *time.Time      `json:"registration_opens_at" db:"registration_opens_at"`
	Closes     *time.Time      `json:"registration_closes_at" db:"registration_closes_at"`
	OpenText   string          `json:"open_text" db:"open_text"`
	ClosedText string          `json:"closed_text" db:"closed_text"`
	BarText    string          `json:"bar_text" db:"bar_text"`
	BarOn      bool            `json:"bar_on" db:"bar_on"`
	Queries    json.RawMessage `json:"queries" db:"queries"` // people to ask, in the footer
}

type track struct {
	ID        string `json:"id" db:"id"`
	Name      string `json:"name" db:"name"`
	Letters   string `json:"letters" db:"letters"`
	Summary   string `json:"summary" db:"summary"`
	Published bool   `json:"published" db:"published"`
}

type statement struct {
	ID        string `json:"id" db:"id"`
	TrackID   string `json:"track_id" db:"track_id"`
	Code      string `json:"code" db:"code"`
	Title     string `json:"title" db:"title"`
	Body      string `json:"body" db:"body"`
	Published bool   `json:"published" db:"published"`
	Hardware  bool   `json:"hardware" db:"hardware"`
	MaxTeams  *int   `json:"max_teams" db:"max_teams"`
}

type moment struct {
	ID        string     `json:"id" db:"id"`
	Title     string     `json:"title" db:"title"`
	Detail    string     `json:"detail" db:"detail"`
	Starts    time.Time  `json:"starts_at" db:"starts_at"`
	Ends      *time.Time `json:"ends_at" db:"ends_at"`
	Published bool       `json:"published" db:"published"`
}

type question struct {
	ID        string `json:"id" db:"id"`
	Question  string `json:"question" db:"question"`
	Answer    string `json:"answer" db:"answer"`
	Published bool   `json:"published" db:"published"`
}

type roundDates struct {
	N      int        `json:"n" db:"n"`
	Name   string     `json:"name" db:"name"`
	Opens  *time.Time `json:"opens_at" db:"opens_at"`
	Closes *time.Time `json:"closes_at" db:"closes_at"`
}

type content struct {
	Rounds     []roundDates    `json:"rounds"`
	Winners    json.RawMessage `json:"winners"` // empty until an admin releases them
	Event      event           `json:"event"`
	Tracks     []track         `json:"tracks"`
	Statements []statement     `json:"statements"`
	Timeline   []moment        `json:"timeline"`
	FAQ        []question      `json:"faq"`
}

// contentFor reads what this person may see. The database leaves out drafts for everyone but admins.
func (a *app) contentFor(ctx context.Context, user string) (c content, err error) {
	err = a.as(ctx, user, func(b *pgx.Batch) {
		b.Queue(`select registration_opens_at, registration_closes_at, open_text, closed_text, bar_text, bar_on, queries from app.event`).Query(func(rows pgx.Rows) (err error) {
			c.Event, err = pgx.CollectExactlyOneRow(rows, pgx.RowToStructByName[event])
			return err
		})
		all(b.Queue(`select id::text, name, app.track_letters(name) as letters, summary, published from app.tracks order by position, name`), &c.Tracks, pgx.RowToStructByName[track])
		all(b.Queue(`select id::text, track_id::text, code, title, body, published, hardware, max_teams from app.statements order by position, code`), &c.Statements, pgx.RowToStructByName[statement])
		all(b.Queue(`select id::text, title, detail, starts_at, ends_at, published from app.timeline order by starts_at, title`), &c.Timeline, pgx.RowToStructByName[moment])
		all(b.Queue(`select id::text, question, answer, published from app.faq order by position, question`), &c.FAQ, pgx.RowToStructByName[question])
		all(b.Queue(`select n, name, opens_at, closes_at from app.rounds where opens_at is not null order by n`), &c.Rounds, pgx.RowToStructByName[roundDates])
		b.Queue(`select app.public_winners()`).QueryRow(func(row pgx.Row) error { return row.Scan(&c.Winners) })
	})
	return
}

const contentKey = "content"

func (a *app) dropContentCache(ctx context.Context) {
	a.contentGen.Add(1)
	a.holding.Lock()
	a.held, a.heldUntil = nil, time.Time{}
	a.holding.Unlock()
	if a.limit.up() {
		a.cache.Del(ctx, contentKey)
	}
}

// publicContent serves every visitor from Redis. One copy of the server asks the database at a time, so
// thousands of people opening the site together cause one read, not thousands.
func (a *app) publicContent(w http.ResponseWriter, r *http.Request, _ who) error {
	ctx := r.Context()
	b, ok := a.cached(ctx)
	if !ok {
		a.filling.Lock()
		defer a.filling.Unlock()
		if b, ok = a.cached(ctx); !ok {
			gen := a.contentGen.Load()
			c, err := a.contentFor(ctx, "")
			if err != nil {
				return err
			}
			if !c.Event.BarOn {
				c.Event.BarText = "" // not ready for visitors yet
			}
			if b, err = json.Marshal(c); err != nil {
				return err
			}
			if a.contentGen.Load() == gen {
				a.holding.Lock()
				if a.contentGen.Load() == gen {
					a.held, a.heldUntil = b, time.Now().Add(2*time.Second)
				}
				a.holding.Unlock()
				if a.limit.up() && a.contentGen.Load() == gen {
					a.cache.Set(ctx, contentKey, b, 30*time.Second) // short, in case an edit lands during the read
					if a.contentGen.Load() != gen {
						a.cache.Del(ctx, contentKey)
					}
				}
			}
		}
	}
	sum := sha256.Sum256(b)
	tag := `"` + hex.EncodeToString(sum[:12]) + `"`
	w.Header().Set("Cache-Control", "no-cache") // the browser keeps a copy but asks if it is still right
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag || r.Header.Get("If-None-Match") == "W/"+tag {
		w.WriteHeader(http.StatusNotModified)
		return nil
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(b)
	return nil
}

func (a *app) cached(ctx context.Context) ([]byte, bool) {
	if !a.limit.up() {
		// Without Redis, each copy of the server holds the answer for two seconds itself.
		a.holding.Lock()
		defer a.holding.Unlock()
		return a.held, a.held != nil && time.Now().Before(a.heldUntil)
	}
	short, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	b, err := a.cache.Get(short, contentKey).Bytes()
	return b, err == nil
}

func (a *app) adminContent(w http.ResponseWriter, r *http.Request, p who) error {
	c, err := a.contentFor(r.Context(), p.ID)
	if err != nil {
		return err
	}
	return reply(w, c)
}

// change runs one content edit, then drops the visitors' copy so the edit shows at once.
func (a *app) change(w http.ResponseWriter, r *http.Request, p who, sql string, args ...any) error {
	if err := a.as(r.Context(), p.ID, func(b *pgx.Batch) { b.Queue(sql, args...) }); err != nil {
		return err
	}
	a.dropContentCache(r.Context())
	return reply(w, map[string]bool{"ok": true})
}

func (a *app) saveEvent(w http.ResponseWriter, r *http.Request, p who) error {
	var in event
	if err := read(r, &in); err != nil {
		return err
	}
	return a.change(w, r, p, `select app.save_event($1)`, in)
}

// itemIn reads the fields of one kind of item, so nothing unexpected reaches the database.
func itemIn(r *http.Request) (any, error) {
	var in any
	switch r.PathValue("kind") {
	case "tracks":
		in = &track{}
	case "statements":
		in = &statement{}
	case "timeline":
		in = &moment{}
	case "faq":
		in = &question{}
	default:
		return nil, fail("not_found")
	}
	if err := read(r, in); err != nil {
		return nil, err
	}
	return in, nil
}

func (a *app) addItem(w http.ResponseWriter, r *http.Request, p who) error {
	in, err := itemIn(r)
	if err != nil {
		return err
	}
	return a.change(w, r, p, `select app.save_item($1, null, $2)`, r.PathValue("kind"), in)
}

func (a *app) saveItem(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	in, err := itemIn(r)
	if err != nil {
		return err
	}
	return a.change(w, r, p, `select app.save_item($1, $2, $3)`, r.PathValue("kind"), id, in)
}

func (a *app) deleteItem(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.change(w, r, p, `select app.delete_item($1, $2)`, r.PathValue("kind"), id)
}

func (a *app) orderItems(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ IDs []string }
	if err := read(r, &in); err != nil {
		return err
	}
	if len(in.IDs) == 0 || len(in.IDs) > 1000 {
		return fail("bad_request")
	}
	for _, id := range in.IDs {
		if !uuid.MatchString(id) {
			return fail("bad_request")
		}
	}
	return a.change(w, r, p, `select app.order_items($1, $2::uuid[])`, r.PathValue("kind"), in.IDs)
}
