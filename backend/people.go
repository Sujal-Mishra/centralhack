package main

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (a *app) health(w http.ResponseWriter, r *http.Request, _ who) error {
	return reply(w, map[string]bool{"ok": true})
}

type me struct {
	Name          string  `json:"name"`
	Email         string  `json:"email"`
	Role          string  `json:"role"`
	Gender        *string `json:"gender"`
	RegNo         *string `json:"reg_no"`
	Phone         *string `json:"phone"`
	Suggested     string  `json:"suggested_reg_no"`
	ProfileLocked bool    `json:"profile_locked"`
}

func (a *app) me(w http.ResponseWriter, r *http.Request, p who) error {
	if p.ID == "" {
		return reply(w, nil)
	}
	var m me
	err := a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		// Many VIT Google accounts have the registration number in the name.
		b.Queue(`select app.clean(name), coalesce(app.reg_in(name), ''), email, role, gender, reg_no, phone, app.profile_locked() from app.users where id = app.me()`).QueryRow(func(row pgx.Row) error {
			return row.Scan(&m.Name, &m.Suggested, &m.Email, &m.Role, &m.Gender, &m.RegNo, &m.Phone, &m.ProfileLocked)
		})
	})
	if err != nil {
		return err
	}
	return reply(w, m)
}

func (a *app) saveProfile(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct {
		Name   *string `json:"name"`
		Gender string  `json:"gender"`
		RegNo  string  `json:"reg_no"`
		Phone  string  `json:"phone"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	return a.done(w, r, p, `select app.save_profile($1, $2, $3, $4)`, in.Name, in.Gender, in.RegNo, in.Phone)
}

func (a *app) done(w http.ResponseWriter, r *http.Request, p who, sql string, args ...any) error {
	if err := a.as(r.Context(), p.ID, func(b *pgx.Batch) { b.Queue(sql, args...) }); err != nil {
		return err
	}
	return reply(w, map[string]bool{"ok": true})
}

// ending runs an admin action that signs someone out, and drops their sessions from the cache too.
func (a *app) ending(w http.ResponseWriter, r *http.Request, p who, sql string, args ...any) error {
	var ended [][]byte
	err := a.as(r.Context(), p.ID, func(b *pgx.Batch) { all(b.Queue(sql, args...), &ended, pgx.RowTo[[]byte]) })
	if err != nil {
		return err
	}
	a.forget(r.Context(), ended)
	return reply(w, map[string]bool{"ok": true})
}

type person struct {
	ID           string     `json:"id" db:"id"`
	Email        string     `json:"email" db:"email"`
	Name         string     `json:"name" db:"name"`
	Role         string     `json:"role" db:"role"`
	Gender       *string    `json:"gender" db:"gender"`
	RegNo        *string    `json:"reg_no" db:"reg_no"`
	Phone        *string    `json:"phone" db:"phone"`
	DefaultAdmin bool       `json:"default_admin" db:"is_default_admin"`
	Blocked      bool       `json:"blocked" db:"blocked"`
	SignedInAt   *time.Time `json:"signed_in_at" db:"signed_in_at"`
}

const pageSize = 50

func (a *app) people(w http.ResponseWriter, r *http.Request, p who) error {
	q := r.URL.Query()
	search, role, after := strings.ToLower(strings.TrimSpace(q.Get("search"))), q.Get("role"), q.Get("after")
	if len(search) > 100 || len(role) > 20 || len(after) > 200 {
		return fail("bad_request")
	}
	out := struct {
		People []person `json:"people"`
		Total  int      `json:"total"`
	}{}
	const match = ` from app.users where ($1 = '' or position($1 in lower(name || ' ' || email || ' ' || coalesce(reg_no, '') || ' ' || coalesce(phone, ''))) > 0) and ($2 = '' or role = $2)`
	err := a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		b.Queue(`select count(*)`+match, search, role).QueryRow(func(row pgx.Row) error { return row.Scan(&out.Total) })
		all(b.Queue(`select id::text, email, name, role, gender, reg_no, phone, is_default_admin, blocked_at is not null as blocked, signed_in_at`+match+` and email > $3 order by email limit $4`, search, role, after, pageSize), &out.People, pgx.RowToStructByName[person])
	})
	if err != nil {
		return err
	}
	return reply(w, out)
}

func (a *app) setRole(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ Email, Role string }
	if err := read(r, &in); err != nil {
		return err
	}
	return a.ending(w, r, p, `select app.set_role($1, $2)`, in.Email, in.Role)
}

var uuid = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func pathID(r *http.Request) (string, error) {
	if id := r.PathValue("id"); uuid.MatchString(id) {
		return id, nil
	}
	return "", fail("not_found")
}

func (a *app) setBlocked(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct{ Blocked *bool }
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Blocked == nil {
		return fail("bad_request")
	}
	return a.ending(w, r, p, `select app.set_blocked($1, $2)`, id, *in.Blocked)
}

func (a *app) setDetails(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct {
		Name   string `json:"name"`
		Gender string `json:"gender"`
		RegNo  string `json:"reg_no"`
		Phone  string `json:"phone"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	return a.ask(w, r, p, `select app.set_details($1, $2, $3, $4, $5)`, id, in.Name, in.Gender, in.RegNo, in.Phone)
}

type entry struct {
	ID     int64           `json:"id" db:"id"`
	At     time.Time       `json:"at" db:"at"`
	Actor  string          `json:"actor" db:"actor"`
	Action string          `json:"action" db:"action"`
	Target string          `json:"target" db:"target"`
	Detail json.RawMessage `json:"detail" db:"detail"`
}

func (a *app) log(w http.ResponseWriter, r *http.Request, p who) error {
	before := int64(1) << 62
	if b := r.URL.Query().Get("before"); b != "" {
		n, err := strconv.ParseInt(b, 10, 64)
		if err != nil {
			return fail("bad_request")
		}
		before = n
	}
	search := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("search")))
	if len(search) > 400 {
		return fail("bad_request")
	}
	out := struct {
		Entries []entry `json:"entries"`
	}{}
	err := a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		all(b.Queue(`select id, at, actor, action, target, detail from app.audit_log
			where id < $1 and ($3 = '' or strpos(lower(actor || ' ' || target || ' ' || detail::text), $3) > 0) order by id desc limit $2`, before, pageSize, search), &out.Entries, pgx.RowToStructByName[entry])
	})
	if err != nil {
		return err
	}
	return reply(w, out)
}

func (a *app) checkLog(w http.ResponseWriter, r *http.Request, p who) error {
	var out struct {
		OK       bool   `json:"ok"`
		Entries  int64  `json:"entries"`
		BrokenAt *int64 `json:"broken_at"`
	}
	err := a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		b.Queue(`select ok, entries, broken_at from app.check_log()`).QueryRow(func(row pgx.Row) error { return row.Scan(&out.OK, &out.Entries, &out.BrokenAt) })
	})
	if err != nil {
		return err
	}
	return reply(w, out)
}
