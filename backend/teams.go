package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

// ask runs one database function or query that answers with JSON, and passes the answer on. An answer of
// {"error": code} means refused; the functions use it where raising an error would undo a count of tries.
func (a *app) ask(w http.ResponseWriter, r *http.Request, p who, sql string, args ...any) error {
	out, err := a.one(r.Context(), p.ID, sql, args...)
	if err != nil {
		return err
	}
	return raw(w, out)
}

func (a *app) one(ctx context.Context, user, sql string, args ...any) ([]byte, error) {
	var out []byte
	err := a.as(ctx, user, func(b *pgx.Batch) {
		b.Queue(sql, args...).QueryRow(func(row pgx.Row) error { return row.Scan(&out) })
	})
	if err != nil {
		return nil, err
	}
	if out == nil {
		return []byte("null"), nil
	}
	var refused struct{ Error string }
	if len(out) < 100 && json.Unmarshal(out, &refused) == nil && refused.Error != "" {
		return nil, fail(refused.Error)
	}
	return out, nil
}

// shown is ask for a change that the live screens or the public pages also show.
func (a *app) shown(w http.ResponseWriter, r *http.Request, p who, sql string, args ...any) error {
	out, err := a.one(r.Context(), p.ID, sql, args...)
	if err != nil {
		return err
	}
	a.dropContentCache(r.Context())
	a.announce(r.Context())
	return raw(w, out)
}

func raw(w http.ResponseWriter, out []byte) error {
	w.Header().Set("Content-Type", "application/json")
	w.Write(out)
	return nil
}

func roundIn(r *http.Request) (int, error) {
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil || n < 0 || n > 9 {
		return 0, fail("not_found")
	}
	return n, nil
}

func (a *app) myTeam(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.my_team_page()`)
}

func (a *app) createTeam(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct {
		Name      string `json:"name"`
		Statement string `json:"statement_id"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if !uuid.MatchString(in.Statement) {
		return fail("pick_statement")
	}
	return a.ask(w, r, p, `select app.create_team($1, $2)`, in.Name, in.Statement)
}

func (a *app) joinTeam(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ Code string }
	if err := read(r, &in); err != nil {
		return err
	}
	if !a.limit.allow(r.Context(), "join:"+p.ID, 10, time.Minute) { // guessing codes
		return fail("slow_down")
	}
	return a.ask(w, r, p, `select app.join_team($1)`, in.Code)
}

func (a *app) leaveTeam(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.leave_team()`)
}

func (a *app) removeMember(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select app.remove_member($1)`, id)
}

func (a *app) replaceCode(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.replace_code()`)
}

func (a *app) changeStatement(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct {
		Statement string `json:"statement_id"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if !uuid.MatchString(in.Statement) {
		return fail("pick_statement")
	}
	return a.ask(w, r, p, `select app.change_statement($1)`, in.Statement)
}

func (a *app) saveHardware(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct {
		Items []struct {
			Name     string `json:"name"`
			Quantity int    `json:"quantity"`
		} `json:"items"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Items == nil {
		return fail("bad_hardware")
	}
	return a.done(w, r, p, `select app.save_hardware($1)`, in.Items)
}

// hardware lists the teams that may ask for hardware, and what they asked for.
func (a *app) hardware(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'track', k.name, 'statement', s.code || ' ' || s.title, 'lead', app.clean(l.name), 'email', l.email, 'phone', l.phone, 'items', coalesce(h.items, '[]'), 'at', h.at) order by h.at is null, t.name), '[]')
		from app.teams t join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id join app.users l on l.id = t.lead_id left join app.hardware h on h.team_id = t.id
		where t.deleted_at is null and (h.at is not null or s.hardware and exists (select from app.entries e join app.rounds r on r.n = e.round_n where e.team_id = t.id and e.round_n = 0 and e.state = 'qualified' and r.published_at is not null))`)
}

func (a *app) submit(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		Description string            `json:"description"`
		Links       map[string]string `json:"links"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if len(in.Links) > 10 {
		return fail("bad_request")
	}
	var checked struct {
		Links map[string]string `json:"links"`
	}
	out, err := a.one(r.Context(), p.ID, `select app.valid_submission($1, $2, $3)`, n, in.Description, in.Links)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(out, &checked); err != nil {
		return err
	}
	k, err := a.deckRules(r.Context(), p.ID, n)
	if err != nil {
		return err
	}
	held := false
	for field, link := range checked.Links {
		if k != nil && field == k.Field && link != "" {
			held = true
		} else if err := a.opens(r.Context(), link); err != nil {
			return err
		}
	}
	if !held {
		if _, err := a.one(r.Context(), p.ID, `select app.submit_checked($1, $2, $3, null)`, n, in.Description, in.Links); err != nil {
			return err
		}
		return reply(w, map[string]string{"status": "accepted"})
	}
	// Kept first, with the time it was sent, and accepted once it is found to match.
	out, err := a.one(r.Context(), p.ID, `select app.hold_submission($1, $2, $3)`, n, in.Description, in.Links)
	if err != nil {
		return err
	}
	var h heldDeck
	if err := json.Unmarshal(out, &h); err != nil {
		return err
	}
	h.Check, h.Link = k, in.Links[k.Field]
	var status string
	if a.full(h.Link) {
		status, err = a.queue(r.Context(), h)
	} else {
		status, err = a.settle(r.Context(), h, 10*time.Second)
	}
	if err != nil {
		return err
	}
	return reply(w, map[string]string{"status": status})
}

// The only addresses the server itself ever visits for a team, so a link cannot send it anywhere private.
var checkedHosts = map[string]bool{"drive.google.com": true, "docs.google.com": true, "github.com": true}

// opens checks that a stranger can open a Google or GitHub link. If the other site is slow or down the link is
// accepted, since a deadline should not depend on it.
func (a *app) opens(ctx context.Context, link string) error {
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.Port() != "" || u.User != nil || !checkedHosts[u.Hostname()] {
		return nil // the database refuses links of the wrong shape
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	private := false
	c := http.Client{Transport: a.web, CheckRedirect: func(to *http.Request, via []*http.Request) error {
		if to.URL.Hostname() == "accounts.google.com" {
			private = true
		}
		if len(via) > 5 || to.URL.Scheme != "https" || to.URL.Port() != "" || !checkedHosts[to.URL.Hostname()] {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil
	}
	res, err := c.Do(req)
	if err != nil {
		var ue *url.Error
		slog.Warn("link not checked", "host", u.Hostname(), "timeout", errors.As(err, &ue) && ue.Timeout())
		return nil
	}
	res.Body.Close()
	switch {
	case private || res.StatusCode == 401 || res.StatusCode == 403:
		return fail("link_private")
	case res.StatusCode == 404 || res.StatusCode == 410:
		return fail("link_dead")
	}
	return nil
}

func (a *app) template(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var name, kind string
	var body []byte
	err = a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		b.Queue(`select name, type, body from app.template_file($1)`, n).QueryRow(func(row pgx.Row) error { return row.Scan(&name, &kind, &body) })
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return fail("not_found")
	}
	if err != nil {
		return err
	}
	return download(w, name, kind, body)
}

var kinds = map[string]string{
	"pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pdf": "application/pdf",
	"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

func download(w http.ResponseWriter, name, kind string, body []byte) error {
	w.Header().Set("Content-Type", kinds[kind])
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(name))
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.Write(body)
	return nil
}
