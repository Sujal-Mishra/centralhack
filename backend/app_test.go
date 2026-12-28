package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"golang.org/x/oauth2"
)

const (
	ownerURL = "postgres://yantra_owner:test@testdb:5432/yantra?sslmode=disable"
	apiURL   = "postgres://yantra_api:it's%20a%20test@testdb:5432/yantra?sslmode=disable&pool_max_conns=40"
	boss     = "boss@vit.ac.in"
)

var (
	owner  *pgxpool.Pool // the installer's account
	server *app
	site   http.Handler
	logs   safeBuffer
)

type safeBuffer struct {
	sync.Mutex
	bytes.Buffer
}

func (b *safeBuffer) Write(p []byte) (int, error) {
	b.Lock()
	defer b.Unlock()
	return b.Buffer.Write(p)
}

func TestMain(m *testing.M) {
	if os.Getenv("TEST_DB") == "" {
		fmt.Println("run tests/run.sh")
		os.Exit(1)
	}
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	ctx := context.Background()
	must := func(err error) {
		if err != nil {
			fmt.Println(err)
			os.Exit(1)
		}
	}
	dir := os.Getenv("MIGRATIONS")
	must(migrate(ctx, ownerURL, apiURL, "", dir))
	must(migrate(ctx, ownerURL, apiURL, boss, dir)) // a second run is harmless, and can add the admin later
	var err error
	owner, err = pgxpool.New(ctx, ownerURL)
	must(err)
	db, err := openDB(ctx, apiURL)
	must(err)
	must(checkAPIRole(ctx, db))
	base, _ := url.Parse("https://yantra.test")
	server = newApp(config{base: base, secure: true, googleID: "client", googleSecret: "hidden-value"}, db, redis.NewClient(&redis.Options{Addr: "testredis:6379"}))
	site = server.handler()
	os.Exit(m.Run())
}

var serial = struct {
	sync.Mutex
	n int
}{}

func next() int { serial.Lock(); defer serial.Unlock(); serial.n++; return serial.n }

// login makes a person with a role and returns their cookie and id.
func login(t *testing.T, role string) (*http.Cookie, string) {
	t.Helper()
	email := fmt.Sprintf("p%d@vitstudent.ac.in", next())
	if role != "participant" {
		email = fmt.Sprintf("s%d@vit.ac.in", next())
		exec(t, `insert into app.users (email, role) values ($1, $2)`, email, role)
	}
	return enter(t, email)
}

func enter(t *testing.T, email string) (*http.Cookie, string) {
	t.Helper()
	w := httptest.NewRecorder()
	if err := server.startSession(w, httptest.NewRequest("GET", "/", nil), "sub:"+email, email, "Someone"); err != nil {
		t.Fatal(err)
	}
	var id string
	if err := owner.QueryRow(context.Background(), `select id::text from app.users where email = $1`, email).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return w.Result().Cookies()[0], id
}

func exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := owner.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func call(c *http.Cookie, method, path, body string, change ...func(*http.Request)) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if method != "GET" {
		r.Header.Set("Content-Type", "application/json")
	}
	if c != nil {
		r.AddCookie(c)
	}
	for _, f := range change {
		f(r)
	}
	w := httptest.NewRecorder()
	site.ServeHTTP(w, r)
	return w
}

// briefly ends a request soon, so that the live connection does not hold up a test.
func briefly(t *testing.T) func(*http.Request) {
	return func(r *http.Request) {
		if r.URL.Path == livePath {
			ctx, cancel := context.WithTimeout(r.Context(), 300*time.Millisecond)
			t.Cleanup(cancel)
			*r = *r.WithContext(ctx)
		}
	}
}

func code(w *httptest.ResponseRecorder) string {
	var e struct{ Code string }
	json.Unmarshal(w.Body.Bytes(), &e)
	return e.Code
}

func want(t *testing.T, w *httptest.ResponseRecorder, status int, c string) {
	t.Helper()
	if w.Code != status || (c != "" && code(w) != c) {
		t.Fatalf("got %d %s, want %d %s", w.Code, w.Body, status, c)
	}
}

// ---- access

// Who may use what, written out a second time on purpose: a slip in routes.go
// or a new endpoint fails the test until someone decides here as well.
var expected = map[string]string{
	"GET /api/health":                                    "anyone",
	"GET /api/auth/options":                              "anyone",
	"GET /api/auth/google":                               "anyone",
	"GET /api/auth/google/callback":                      "anyone",
	"POST /api/auth/sign-out":                            "anyone",
	"GET /api/me":                                        "anyone",
	"PUT /api/me/profile":                                "participant",
	"GET /api/content":                                   "anyone",
	"GET /api/admin/content":                             "admin",
	"PUT /api/admin/event":                               "admin",
	"POST /api/admin/content/{kind}":                     "admin",
	"PUT /api/admin/content/{kind}/{id}":                 "admin",
	"DELETE /api/admin/content/{kind}/{id}":              "admin",
	"PUT /api/admin/order/{kind}":                        "admin",
	"GET /api/admin/statements/sheet":                    "admin",
	"POST /api/admin/statements/sheet":                   "admin",
	"PUT /api/team/hardware":                             "participant",
	"GET /api/admin/hardware":                            "admin",
	"GET /api/admin/people":                              "admin",
	"PUT /api/admin/people/role":                         "admin",
	"PUT /api/admin/people/{id}/blocked":                 "admin",
	"PUT /api/admin/people/{id}/details":                 "admin",
	"GET /api/admin/log":                                 "admin",
	"GET /api/admin/log/check":                           "admin",
	"GET /api/me/certificates":                           "participant",
	"GET /api/me/certificates/{id}":                      "participant",
	"GET /api/team":                                      "participant",
	"POST /api/team":                                     "participant",
	"POST /api/team/join":                                "participant",
	"POST /api/team/leave":                               "participant",
	"POST /api/team/code":                                "participant",
	"PUT /api/team/statement":                            "participant",
	"DELETE /api/team/members/{id}":                      "participant",
	"PUT /api/team/rounds/{n}":                           "participant",
	"POST /api/team/rounds/{n}/check":                    "participant",
	"POST /api/team/rounds/{n}/recheck":                  "participant",
	"POST /api/admin/rounds/{n}/recheck":                 "admin",
	"PUT /api/admin/rounds/{n}/check":                    "admin",
	"GET /api/admin/files/{id}/headings":                 "admin",
	"GET /api/rounds/{n}/template":                       "participant admin",
	"GET /api/judge":                                     "judge",
	"PUT /api/judge/score":                               "judge",
	"PUT /api/score/correct":                             "judge admin",
	"GET /api/live":                                      "display admin",
	"POST /api/admin/files":                              "admin",
	"GET /api/admin/rounds":                              "admin",
	"POST /api/admin/rounds":                             "admin",
	"PUT /api/admin/rounds/{n}":                          "admin",
	"DELETE /api/admin/rounds/{n}":                       "admin",
	"PUT /api/admin/rounds/{n}/rubric":                   "admin",
	"PUT /api/admin/rounds/{n}/note":                     "admin",
	"GET /api/admin/rounds/{n}/progress":                 "admin",
	"PUT /api/judge/freeze":                              "judge",
	"POST /api/admin/teams":                              "admin",
	"PUT /api/admin/rounds/{n}/marks":                    "admin",
	"POST /api/admin/rounds/{n}/publish":                 "admin",
	"GET /api/admin/rounds/{n}/teams":                    "admin",
	"PUT /api/admin/rounds/{n}/qualified":                "admin",
	"GET /api/admin/rounds/{n}/panels":                   "admin",
	"POST /api/admin/rounds/{n}/panels":                  "admin",
	"POST /api/admin/rounds/{n}/distribute":              "admin",
	"PUT /api/admin/rounds/{n}/auto":                     "admin",
	"PUT /api/admin/rounds/{n}/apart":                    "admin",
	"PUT /api/admin/rounds/{n}/score":                    "admin",
	"PUT /api/admin/rounds/{n}/freeze":                   "admin",
	"PUT /api/admin/rounds/{n}/move":                     "admin",
	"PUT /api/admin/panels/{id}":                         "admin",
	"DELETE /api/admin/panels/{id}":                      "admin",
	"GET /api/admin/teams/{id}":                          "admin",
	"POST /api/admin/teams/{id}/delete":                  "admin",
	"POST /api/admin/teams/{id}/restore":                 "admin",
	"GET /api/admin/deleted-teams":                       "admin",
	"GET /api/admin/winners":                             "admin",
	"PUT /api/admin/winners":                             "admin",
	"PUT /api/admin/winners/released":                    "admin",
	"GET /api/admin/password":                            "admin",
	"POST /api/admin/password":                           "admin",
	"PUT /api/admin/password":                            "admin",
	"POST /api/admin/password/code":                      "admin",
	"GET /api/admin/certificates":                        "admin",
	"PUT /api/admin/certificates/{kind}":                 "admin",
	"PUT /api/admin/certificates/{kind}/released":        "admin",
	"GET /api/admin/certificates/{kind}/background":      "admin",
	"GET /api/admin/certificates/{kind}/sample":          "admin",
	"GET /api/admin/certificates/{kind}/people":          "admin",
	"GET /api/admin/certificates/{kind}/people/{id}":     "admin",
	"GET /api/admin/certificates/{kind}/download/{pack}": "admin",
	"GET /api/admin/fonts/{font}":                        "admin",
	"GET /api/admin/export/{what}":                       "admin",
	"GET /api/admin/records/check":                       "admin",
}

func TestEveryEndpointAsEveryRole(t *testing.T) {
	const id = "00000000-0000-4000-8000-000000000000"
	for _, rt := range server.routes() {
		may, listed := expected[rt.method+" "+rt.path]
		if !listed {
			t.Errorf("%s %s is not in the list above", rt.method, rt.path)
			continue
		}
		path := strings.NewReplacer("{id}", id, "{kind}", "faq", "{n}", "0", "{what}", "registrations", "{font}", "lora-r").Replace(rt.path)
		for _, role := range []string{"", "participant", "judge", "display", "admin"} {
			var c *http.Cookie
			if role != "" {
				c, _ = login(t, role)
			}
			w := call(c, rt.method, path, `{}`, briefly(t))
			allowed := may == "anyone" || (role != "" && slices.Contains(strings.Fields(may), role))
			switch {
			case allowed && (w.Code == 401 || code(w) == "forbidden" || w.Code >= 500):
				t.Errorf("%s %s as %q: refused with %d %s", rt.method, rt.path, role, w.Code, w.Body)
			case !allowed && role == "" && w.Code != 401, !allowed && role != "" && w.Code != 403:
				t.Errorf("%s %s as %q: got in with %d", rt.method, rt.path, role, w.Code)
			}
		}
	}
	want(t, call(nil, "GET", "/api/nothing", ""), 404, "not_found")
	if b := strings.TrimSpace(call(nil, "GET", "/api/me", "").Body.String()); b != "null" {
		t.Errorf("a visitor is told %s", b)
	}
}

func TestBuildHasNoTestSignIn(t *testing.T) {
	w := call(nil, "POST", "/api/auth/test", `{"email":"admin.test@vit.ac.in","name":""}`)
	if !testSignIn {
		want(t, w, 404, "not_found")
		return
	}
	want(t, w, 200, "")
	want(t, call(nil, "POST", "/api/auth/test", `{"email":"boss@vit.ac.in"}`), 403, "not_vit")
}

func TestOtherWebsitesCannotSendChanges(t *testing.T) {
	c, _ := login(t, "participant")
	body := `{"gender":"man","reg_no":"24BCE9001","phone":"9876543210"}`
	for name, f := range map[string]func(*http.Request){
		"fetch header": func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
		"origin":       func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
	} {
		if w := call(c, "PUT", "/api/me/profile", body, f); w.Code != 403 {
			t.Errorf("%s: %d", name, w.Code)
		}
	}
	want(t, call(c, "PUT", "/api/me/profile", body, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }), 400, "bad_request")
	want(t, call(c, "PUT", "/api/me/profile", `{"gender":"`+strings.Repeat("a", 70<<10)+`"}`), 400, "bad_request")
	want(t, call(c, "PUT", "/api/me/profile", `{"gender":"man","reg_no":"24BCE9001","phone":"9876543210","role":"admin"}`), 400, "bad_request")
}

func TestLimits(t *testing.T) {
	c, _ := login(t, "participant")
	flood := func(c *http.Cookie, site http.Handler) bool {
		for range 130 { // two windows' worth, in case the minute turns over
			r := httptest.NewRequest("PUT", "/api/me/profile", strings.NewReader(`{}`))
			r.Header.Set("Content-Type", "application/json")
			r.AddCookie(c)
			w := httptest.NewRecorder()
			site.ServeHTTP(w, r)
			if w.Code == 429 {
				return true
			}
		}
		return false
	}
	if !flood(c, site) {
		t.Error("no limit")
	}
	other, _ := login(t, "participant")
	if call(other, "PUT", "/api/me/profile", `{}`).Code == 429 {
		t.Error("one person's limit stopped another")
	}
	broken := newApp(server.cfg, server.db, redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1}))
	if !flood(other, broken.handler()) {
		t.Error("no limit while Redis is down")
	}
}

// One device flooding from an address does not stop the people who are signed in behind the same address.
func TestSharedAddress(t *testing.T) {
	person, _ := login(t, "participant")
	for what, a := range map[string]*app{"with Redis": server, "without Redis": newApp(server.cfg, server.db, redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1}))} {
		site, ip := a.handler(), fmt.Sprintf("192.0.2.%d", len(what))
		ask := func(c *http.Cookie) int {
			r := httptest.NewRequest("GET", "/api/me", nil)
			r.Header.Set("X-Real-IP", ip)
			if c != nil {
				r.AddCookie(c)
			}
			w := httptest.NewRecorder()
			site.ServeHTTP(w, r)
			return w.Code
		}
		fake := func(i int) *http.Cookie {
			return &http.Cookie{Name: person.Name, Value: fmt.Sprintf("%043d", i)}
		}
		blocked := false
		for range 12100 { // two windows at most
			if blocked = ask(nil) == 429; blocked {
				break
			}
		}
		if !blocked {
			t.Fatal(what, "a flood is not stopped")
		}
		stop := make(chan struct{})
		var wg sync.WaitGroup
		for n := range 20 { // made-up sessions meanwhile
			wg.Go(func() {
				for i := n * 1e6; ; i++ {
					select {
					case <-stop:
						return
					default:
						ask(fake(i))
					}
				}
			})
		}
		for i := range 100 {
			if c := ask(person); c != 200 {
				t.Errorf("%s: a signed-in person was refused during the flood: %d, request %d", what, c, i)
				break
			}
		}
		close(stop)
		wg.Wait()
	}
}

// The registration number in a Google name is found wherever it stands.
func TestNumberInName(t *testing.T) {
	for from, want := range map[string][2]string{
		"Asha Rao 24BCE1234":     {"Asha Rao", "24BCE1234"},
		"24BCE1234 Asha Rao":     {"Asha Rao", "24BCE1234"},
		"Asha Rao (24BCE1234)":   {"Asha Rao", "24BCE1234"},
		"Asha Rao [24bce1234]":   {"Asha Rao", "24BCE1234"},
		"Asha Rao-24BCE1234":     {"Asha Rao", "24BCE1234"},
		"Asha Rao - 24BCE1234":   {"Asha Rao", "24BCE1234"},
		"24BCE1234_Asha Rao":     {"Asha Rao", "24BCE1234"},
		"Asha 24BCE1234 Rao":     {"Asha Rao", "24BCE1234"},
		"Anne-Marie D'Souza":     {"Anne-Marie D'Souza", ""},
		"D'Souza A. (24BCE1234)": {"D'Souza A.", "24BCE1234"},
		"24BCE1234":              {"", "24BCE1234"},
		"Asha Rao 124BCE12345":   {"Asha Rao 124BCE12345", ""},
		"":                       {"", ""},
	} {
		if name, reg := value(t, `select app.clean($1)`, from), value(t, `select coalesce(app.reg_in($1), '')`, from); name != want[0] || reg != want[1] {
			t.Errorf("%q became %q and %q", from, name, reg)
		}
	}
	// Staff names are kept in capitals too, without the number.
	exec(t, `insert into app.users (email, role) values ('caps.rao@vit.ac.in', 'judge')`)
	exec(t, `select app.sign_in('caps-1', 'caps.rao@vit.ac.in', 'Judge Rao 24bce1234', decode(repeat('ca', 32), 'hex'))`)
	if s := value(t, `select name from app.users where email = 'caps.rao@vit.ac.in'`); s != "JUDGE RAO" {
		t.Error("a staff name was kept as", s)
	}
	// The form a new student sees.
	c, id := login(t, "participant")
	exec(t, `update app.users set name = 'ASHA RAO (24BCE9191)', reg_no = null where id = $1`, id)
	if m := get(t, c, "/api/me"); at(m, "name") != "ASHA RAO" || at(m, "suggested_reg_no") != "24BCE9191" {
		t.Error("the form is filled in with", text(m))
	}
}

// ---- the database on its own, as if the website had a bug

func asAPI(t *testing.T, user string, f func(pgx.Tx) error) error {
	t.Helper()
	ctx := context.Background()
	return pgx.BeginFunc(ctx, server.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select set_config('app.user_id', $1, true)`, user); err != nil {
			return err
		}
		return f(tx)
	})
}

func TestDatabaseRefusesEvenIfTheWebsiteIsWrong(t *testing.T) {
	ctx := context.Background()
	_, a := login(t, "participant")
	_, b := login(t, "participant")
	_, judge := login(t, "judge")
	_, chief := login(t, "admin")
	seen := func(user, table string) (n int) {
		if err := asAPI(t, user, func(tx pgx.Tx) error { return tx.QueryRow(ctx, "select count(*) from app."+table).Scan(&n) }); err != nil {
			t.Fatal(err)
		}
		return
	}
	for name, id := range map[string]string{"participant": a, "judge": judge} {
		if n := seen(id, "users"); n != 1 {
			t.Errorf("a %s sees %d people", name, n)
		}
		if n := seen(id, "audit_log"); n != 0 {
			t.Errorf("a %s sees %d log entries", name, n)
		}
	}
	if seen("", "users") != 0 || seen("", "audit_log") != 0 {
		t.Error("nobody in particular can read people or the log")
	}
	if seen(chief, "users") < 4 || seen(chief, "audit_log") < 1 {
		t.Error("an admin cannot see everyone")
	}
	for _, sql := range []string{
		`select * from app.vault`, `select app.check_password('x')`, `select app.check_code('1', 'delete')`, `update app.vault set password_hash = null`, `update app.scores set total = 100`, `delete from app.scores`,
		`update app.entries set state = 'qualified'`, `insert into app.winners (rank, title, team_id) values (1, 'x', gen_random_uuid())`, `update app.teams set lead_id = app.me()`, `select app.qualifiers(0)`, `select app.log_qualifiers(0, 'x')`, `select app.new_code()`,
		`select * from app.sessions`, `select google_sub from app.users`, `select * from migrations.done`,
		`update app.users set role = 'admin'`, `insert into app.users (email) values ('x@vitstudent.ac.in')`, `delete from app.users`, `truncate app.users cascade`,
		`update app.event set round0_opens_at = null`, `insert into app.sessions values ('\x00', gen_random_uuid(), now(), now())`,
		`update app.audit_log set actor = 'x'`, `delete from app.audit_log`, `select app.write_log('x', 'x', '{}')`,
		`select app.ensure_default_admin('x@vit.ac.in')`, `alter table app.users disable row level security`, `drop schema app cascade`,
		`create table app.mine (a int)`, `set role yantra_owner`, `select pg_read_file('/etc/passwd')`, `create role other`,
	} {
		for _, id := range []string{a, chief} {
			if asAPI(t, id, func(tx pgx.Tx) error { _, err := tx.Exec(ctx, sql); return err }) == nil {
				t.Errorf("allowed: %s", sql)
			}
		}
	}
	for _, sql := range []string{`select app.set_role('` + "x@vit.ac.in" + `', 'admin')`, `select app.set_blocked('` + b + `', true)`, `select app.set_reg_no('` + b + `', '24BCE0001')`, `select * from app.check_log()`, `select app.save_event('{}')`, `select app.save_item('faq', null, '{}')`, `select app.delete_item('faq', '` + b + `')`, `select app.order_items('faq', '{}')`} {
		for _, id := range []string{a, judge, ""} {
			err := asAPI(t, id, func(tx pgx.Tx) error { _, err := tx.Exec(ctx, sql); return err })
			if codeOf(err) != "forbidden" {
				t.Errorf("%s: %v", sql, err)
			}
		}
	}
}

func TestDatabaseRulesCoverEverything(t *testing.T) {
	check := func(what, sql string) {
		rows, err := owner.Query(context.Background(), sql)
		if err != nil {
			t.Fatal(err)
		}
		bad, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil || len(bad) > 0 {
			t.Errorf("%s: %v %v", what, bad, err)
		}
	}
	check("tables without row-level security", `select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('app', 'migrations') and c.relkind in ('r', 'p') and not c.relrowsecurity`)
	check("functions anyone can run", `select p.proname::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x where n.nspname = 'app' and x.grantee = 0`)
	check("functions without a fixed search path", `select p.proname::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and not coalesce(p.proconfig::text like '%search_path=%', false)`)
	check("tables the website can write to directly", `select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relkind = 'r' and has_any_column_privilege('yantra_api', c.oid, 'insert, update')`)
}

// ---- people

func TestWhoCanSignIn(t *testing.T) {
	try := func(sub, email string) string {
		return codeOf(server.startSession(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), sub, email, "X"))
	}
	for email, want := range map[string]string{
		"new@vitstudent.ac.in": "", "NEW@VITSTUDENT.AC.IN": "", "a@gmail.com": "not_vit", "a@vitstudent.ac.in.evil.com": "not_vit", "a@evilvitstudent.ac.in": "not_vit",
		"a@b@vitstudent.ac.in": "not_vit", "@vitstudent.ac.in": "not_vit", "a@sub.vit.ac.in": "not_vit", "stranger@vit.ac.in": "staff_not_added", "": "not_vit",
	} {
		if got := try("s1", email); got != want {
			t.Errorf("%q: got %q, want %q", email, got, want)
		}
	}
	if got := try("someone-else", "new@vitstudent.ac.in"); got != "account_mismatch" {
		t.Errorf("a second Google account got in: %q", got)
	}
	var wg sync.WaitGroup
	for range 60 {
		wg.Go(func() {
			if got := try("s2", "rush@vitstudent.ac.in"); got != "" {
				t.Error(got)
			}
		})
	}
	wg.Wait()
}

func TestSessions(t *testing.T) {
	c, id := login(t, "participant")
	if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteLaxMode || !strings.HasPrefix(c.Name, "__Host-") {
		t.Errorf("weak cookie: %v", c)
	}
	h := sha256.Sum256([]byte(c.Value))
	var n int
	owner.QueryRow(context.Background(), `select count(*) from app.sessions where user_id = $1 and token_hash = $2`, id, h[:]).Scan(&n)
	if n != 1 {
		t.Error("the session is not stored as a hash")
	}
	want(t, call(c, "POST", "/api/auth/sign-out", `{}`), 200, "")
	want(t, call(c, "PUT", "/api/me/profile", `{}`), 401, "sign_in")
	c, id = login(t, "participant")
	exec(t, `update app.sessions set expires_at = now() - interval '1 second' where user_id = $1`, id)
	want(t, call(c, "PUT", "/api/me/profile", `{}`), 401, "sign_in")
}

func TestProfile(t *testing.T) {
	c, own := login(t, "participant")
	save := func(c *http.Cookie, gender, reg string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/me/profile", fmt.Sprintf(`{"gender":%q,"reg_no":%q,"phone":"9876543210"}`, gender, reg))
	}
	phone := func(c *http.Cookie, n string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/me/profile", fmt.Sprintf(`{"gender":"woman","reg_no":"24BCE1235","phone":%q}`, n))
	}
	name := func(c *http.Cookie, n string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/me/profile", text(J{"name": n, "gender": "woman", "reg_no": "24BCE1235", "phone": "9876543210"}))
	}
	for _, reg := range []string{"", "24bce1234", "24BCE123", "24BCE12345", "2ABCE1234", "24BC11234", " 24BCE1234", "24BCE1234\n", "24BCE1234;drop"} {
		want(t, save(c, "woman", reg), 422, "bad_reg_no")
	}
	want(t, save(c, "x", "24BCE1234"), 422, "bad_gender")
	want(t, save(c, "woman", "24BCE1234"), 200, "")
	want(t, save(c, "woman", "24BCE1235"), 200, "")
	for _, n := range []string{"", "12345", "5876543210", "98765432101", "+91 12345 67890", "+0123456789", "call me", "9876543210;drop", "+971 50 123 4567", "+1 987 654 3210", "+44 7911 123456"} {
		want(t, phone(c, n), 422, "bad_phone")
	}
	for typed, kept := range map[string]string{"+91 98765-43210": "9876543210", "098765 43211": "9876543211"} {
		want(t, phone(c, typed), 200, "")
		if w := call(c, "GET", "/api/me", ""); !strings.Contains(w.Body.String(), `"phone":"`+kept+`"`) {
			t.Errorf("%s was kept as %s", typed, w.Body)
		}
	}
	for _, n := range []string{"", "A", "24BCE1234", "Asha 2", "=SUM(A1)", "<b>Asha</b>", strings.Repeat("A", 81)} {
		want(t, name(c, n), 422, "bad_name")
	}
	want(t, name(c, "  asha   o’neil 24BCE1235 "), 200, "")
	is := func(want string) {
		t.Helper()
		if w := call(c, "GET", "/api/me", ""); !strings.Contains(w.Body.String(), want) {
			t.Errorf("no %s in %s", want, w.Body)
		}
	}
	is(`"name":"ASHA O'NEIL"`)
	want(t, save(c, "woman", "24BCE1235"), 200, "")
	exec(t, `select app.sign_in(google_sub, email, 'Google Name', sha256('x')) from app.users where id = $1`, own)
	is(`"name":"ASHA O'NEIL"`) // signing in again does not bring Google's name back
	want(t, phone(c, "9876543210"), 200, "")
	other, id := login(t, "participant")
	want(t, save(other, "man", "24BCE1235"), 409, "reg_no_taken")

	exec(t, `update app.event set round0_opens_at = now() - interval '1 second'`)
	defer exec(t, `update app.event set round0_opens_at = null`)
	want(t, save(c, "woman", "24BCE1236"), 409, "profile_locked")
	want(t, phone(c, "9000000001"), 409, "profile_locked")
	want(t, name(c, "Someone Else"), 409, "profile_locked")
	want(t, name(c, "asha o’neil"), 200, "") // the same details again change nothing
	exec(t, `update app.users set phone = null where id = $1`, own)
	want(t, name(c, "asha o'neil"), 200, "")          // a missing number can still be added
	want(t, save(other, "man", "24BCE1237"), 200, "") // a late arrival can still fill it in, once
	want(t, save(other, "man", "24BCE1238"), 409, "profile_locked")
	chief, _ := login(t, "admin")
	fix := func(body string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/people/"+id+"/details", body)
	}
	for body, code := range map[string]string{`{"reg_no":"24BCE1235"}`: "reg_no_taken", `{"reg_no":"1"}`: "bad_reg_no", `{"name":"R2"}`: "bad_name", `{"gender":"x"}`: "bad_gender", `{"phone":"1"}`: "bad_phone"} {
		want(t, fix(body), map[bool]int{true: 409, false: 422}[code == "reg_no_taken"], code)
	}
	want(t, fix(`{"name":"ravi k","gender":"other","reg_no":"24BCE1239","phone":"9000000009"}`), 200, "")
	want(t, call(other, "PUT", "/api/admin/people/"+id+"/details", `{}`), 403, "forbidden")
	if got := value(t, `select concat_ws(' ', name, gender, reg_no, phone) from app.users where id = $1`, id); got != "RAVI K other 24BCE1239 9000000009" {
		t.Error("an admin's correction was kept as", got)
	}
	var detail string
	owner.QueryRow(context.Background(), `select detail::text from app.audit_log where action = 'details.changed' order by id desc limit 1`).Scan(&detail)
	if !strings.Contains(detail, "24BCE1237") || !strings.Contains(detail, "24BCE1239") {
		t.Errorf("not logged: %s", detail)
	}
}

func TestRoles(t *testing.T) {
	chief, chiefID := login(t, "admin")
	set := func(c *http.Cookie, email, role string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/admin/people/role", fmt.Sprintf(`{"email":%q,"role":%q}`, email, role))
	}
	want(t, set(chief, "Prof@VIT.ac.in", "judge"), 200, "") // added before the first sign-in
	prof, profID := enter(t, "prof@vit.ac.in")
	want(t, call(prof, "GET", "/api/admin/people", ""), 403, "forbidden")
	want(t, set(chief, "prof@vit.ac.in", "admin"), 200, "")
	want(t, call(prof, "GET", "/api/admin/people", ""), 401, "sign_in") // a new role ends old sessions at once
	prof, _ = enter(t, "prof@vit.ac.in")
	want(t, call(prof, "GET", "/api/admin/people?search=PROF", ""), 200, "")
	want(t, call(chief, "PUT", "/api/admin/people/"+profID+"/blocked", `{"blocked":true}`), 200, "")
	want(t, call(prof, "GET", "/api/admin/people", ""), 401, "sign_in")
	if codeOf(server.startSession(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), "sub:prof@vit.ac.in", "prof@vit.ac.in", "")) != "blocked" {
		t.Error("a blocked person signed in")
	}
	want(t, set(chief, "prof@vit.ac.in", "participant"), 422, "staff_domain")
	want(t, set(chief, "a@gmail.com", "judge"), 403, "not_vit")
	want(t, set(chief, "x@vit.ac.in", "king"), 422, "bad_role")
	want(t, call(chief, "PUT", "/api/admin/people/"+chiefID+"/blocked", `{"blocked":true}`), 409, "own_account")
	want(t, call(chief, "PUT", "/api/admin/people/"+profID+"/blocked", `{}`), 400, "bad_request")
	// Search words are plain text, not patterns or SQL.
	for _, q := range []string{"%25", "_", "'%20or%201=1--"} {
		var out struct{ Total int }
		json.Unmarshal(call(chief, "GET", "/api/admin/people?search="+q, "").Body.Bytes(), &out)
		if out.Total != 0 {
			t.Errorf("search %q found %d", q, out.Total)
		}
	}
}

func TestDefaultAdminCannotBeChanged(t *testing.T) {
	ctx := context.Background()
	chief, _ := login(t, "admin")
	_, id := enter(t, boss)
	want(t, call(chief, "PUT", "/api/admin/people/role", `{"email":"boss@vit.ac.in","role":"judge"}`), 409, "default_admin")
	want(t, call(chief, "PUT", "/api/admin/people/"+id+"/blocked", `{"blocked":true}`), 409, "default_admin")
	for _, sql := range []string{`update app.users set role = 'judge' where is_default_admin`, `update app.users set email = 'new@vit.ac.in' where is_default_admin`, `update app.users set is_default_admin = false where is_default_admin`, `delete from app.users where is_default_admin`, `insert into app.users (email, role, is_default_admin) values ('two@vit.ac.in', 'admin', true)`} {
		if _, err := owner.Exec(ctx, sql); err == nil {
			t.Errorf("allowed: %s", sql)
		}
	}
	if migrate(ctx, ownerURL, apiURL, "someone.else@vit.ac.in", os.Getenv("MIGRATIONS")) == nil {
		t.Error("the installer replaced the default admin")
	}
}

func TestLogShowsTampering(t *testing.T) {
	ctx := context.Background()
	chief, _ := login(t, "admin")
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Go(func() {
			want(t, call(chief, "PUT", "/api/admin/people/role", fmt.Sprintf(`{"email":"many%d@vit.ac.in","role":"judge"}`, i)), 200, "")
		})
	}
	wg.Wait()
	check := func() (ok bool) {
		var out struct{ OK bool }
		json.Unmarshal(call(chief, "GET", "/api/admin/log/check", "").Body.Bytes(), &out)
		return out.OK
	}
	if !check() {
		t.Fatal("a good log fails the check")
	}
	// The search looks through the whole log, and its words are only ever words.
	for find, n := range map[string]int{"MANY7@": 1, "%25": 0, "%27%20or%201%3D1%20--": 0} {
		var out struct{ Entries []struct{ Target string } }
		json.Unmarshal(call(chief, "GET", "/api/admin/log?search="+find, "").Body.Bytes(), &out)
		if len(out.Entries) != n || n == 1 && !strings.Contains(out.Entries[0].Target, "many7@") {
			t.Errorf("searching the log for %s found %d", find, len(out.Entries))
		}
	}
	want(t, call(chief, "GET", "/api/admin/log?search="+strings.Repeat("a", 401), ""), 400, "")
	if _, err := owner.Exec(ctx, `delete from app.audit_log`); err == nil {
		t.Error("the log can be deleted")
	}
	// Someone with full control of the database turns the protection off and edits a row.
	for _, sql := range []string{`update app.audit_log set detail = '{"to": "admin"}' where id = 5`, `delete from app.audit_log where id = 5`, `update app.audit_log set at = at + interval '1 microsecond' where id = 5`} {
		tx, _ := owner.Begin(ctx)
		for _, s := range []string{`alter table app.audit_log disable trigger user`, sql, `select set_config('app.user_id', (select id::text from app.users where is_default_admin), true)`} {
			if _, err := tx.Exec(ctx, s); err != nil {
				t.Fatal(err)
			}
		}
		var ok bool
		if err := tx.QueryRow(ctx, `select ok from app.check_log()`).Scan(&ok); err != nil || ok {
			t.Errorf("not noticed: %s %v", sql, err)
		}
		tx.Rollback(ctx)
	}
}

// ---- Google, with a stand-in that signs its own tokens

func TestGoogle(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	wrong, _ := rsa.GenerateKey(rand.Reader, 2048)
	var idToken string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("code_verifier") == "" || r.FormValue("client_secret") != "hidden-value" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"access_token": "x", "token_type": "Bearer", "id_token": idToken})
	}))
	defer fake.Close()
	googleEndpoint = oauth2.Endpoint{AuthURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: fake.URL, AuthStyle: oauth2.AuthStyleInParams}
	googleKeys = &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{key.Public()}}

	try := func(next string, change func(map[string]any, *url.Values), sign *rsa.PrivateKey) (string, []*http.Cookie) {
		start := call(nil, "GET", "/api/auth/google?next="+url.QueryEscape(next), "")
		to, _ := url.Parse(start.Header().Get("Location"))
		if to.Query().Get("code_challenge_method") != "S256" || strings.Contains(to.String(), "hidden-value") {
			t.Fatalf("weak request: %s", to)
		}
		claims := map[string]any{"iss": "https://accounts.google.com", "aud": "client", "sub": "g1", "exp": time.Now().Add(time.Hour).Unix(), "nonce": to.Query().Get("nonce"), "email": "g1@vitstudent.ac.in", "email_verified": true, "hd": "vitstudent.ac.in", "name": "G One 24BCE7777"}
		q := url.Values{"state": {to.Query().Get("state")}, "code": {"c"}}
		if change != nil {
			change(claims, &q)
		}
		s, _ := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: sign}, nil)
		idToken, _ = jwt.Signed(s).Claims(claims).Serialize()
		w := call(start.Result().Cookies()[0], "GET", "/api/auth/google/callback?"+q.Encode(), "")
		return w.Header().Get("Location"), w.Result().Cookies()
	}
	at, cookies := try("/team", nil, key)
	if at != "/team" || len(cookies) != 2 {
		t.Fatalf("a good sign-in failed: %s", at)
	}
	var session *http.Cookie
	for _, c := range cookies {
		if strings.Contains(c.Name, sessionCookie) {
			session = c
		}
	}
	var m me
	json.Unmarshal(call(session, "GET", "/api/me", "").Body.Bytes(), &m)
	if m.Name != "G ONE" || m.Suggested != "24BCE7777" {
		t.Errorf("got %+v", m)
	}
	for _, next := range []string{"//evil.example", "https://evil.example", "/\\evil.example", "/a?b=//c", "javascript:alert(1)"} {
		if at, _ := try(next, nil, key); at != "/dashboard" {
			t.Errorf("%q led to %q", next, at)
		}
	}
	for name, f := range map[string]func(map[string]any, *url.Values){
		"wrong state":       func(_ map[string]any, q *url.Values) { q.Set("state", "x") },
		"no state":          func(_ map[string]any, q *url.Values) { q.Del("state") },
		"wrong nonce":       func(c map[string]any, _ *url.Values) { c["nonce"] = "x" },
		"other site":        func(c map[string]any, _ *url.Values) { c["aud"] = "x" },
		"other issuer":      func(c map[string]any, _ *url.Values) { c["iss"] = "https://evil.example" },
		"expired":           func(c map[string]any, _ *url.Values) { c["exp"] = time.Now().Add(-time.Hour).Unix() },
		"unverified email":  func(c map[string]any, _ *url.Values) { c["email_verified"] = false },
		"personal account":  func(c map[string]any, _ *url.Values) { delete(c, "hd") },
		"another college":   func(c map[string]any, _ *url.Values) { c["hd"], c["email"] = "other.ac.in", "a@other.ac.in" },
		"unknown staff":     func(c map[string]any, _ *url.Values) { c["hd"], c["email"] = "vit.ac.in", "nobody@vit.ac.in" },
		"domain mismatch":   func(c map[string]any, _ *url.Values) { c["hd"] = "vit.ac.in" },
		"cancelled by user": func(_ map[string]any, q *url.Values) { q.Del("code"); q.Set("error", "access_denied") },
	} {
		if at, cookies := try("/", f, key); !strings.HasPrefix(at, "/sign-in?problem=") || len(cookies) != 1 {
			t.Errorf("%s: got in, %s", name, at)
		}
	}
	if at, _ := try("/", nil, wrong); !strings.HasPrefix(at, "/sign-in?problem=") {
		t.Error("a token signed by someone else was accepted")
	}
}

// ---- settings

func TestUnsafeSettingsAreRefused(t *testing.T) {
	ctx := context.Background()
	for _, u := range []string{"postgres://a:b@db.example.supabase.co/x", "postgres://a:b@db.example.supabase.co/x?sslmode=disable", "postgres://a:b@db.example.supabase.co/x?sslmode=require", "postgres://a:b@db.example.supabase.co/x?sslmode=prefer"} {
		if db, err := openDB(ctx, u); err == nil {
			db.Close()
			t.Errorf("accepted %s", u)
		}
	}
	if db, err := openDB(ctx, "postgres://a:b@db.example.supabase.co/x?sslmode=verify-full"); err != nil {
		t.Error(err)
	} else {
		db.Close()
	}
	if checkAPIRole(ctx, owner) == nil {
		t.Error("the website would run with the owner account")
	}
	os.Setenv("SITE_URL", "http://yantra.example")
	if _, err := loadConfig(); err == nil {
		t.Error("the site would run without HTTPS")
	}
}

// ---- content

func TestContent(t *testing.T) {
	chief, _ := login(t, "admin")
	student, _ := login(t, "participant")
	visit := func(c *http.Cookie, path string) (out content) {
		w := call(c, "GET", path, "")
		want(t, w, 200, "")
		json.Unmarshal(w.Body.Bytes(), &out)
		return
	}
	add := func(kind, body string) {
		t.Helper()
		want(t, call(chief, "POST", "/api/admin/content/"+kind, body), 200, "")
	}
	add("tracks", `{"name":"Open","summary":"s","published":true}`)
	add("tracks", `{"name":"Hidden","published":false}`)
	all := visit(chief, "/api/admin/content")
	open, hidden := all.Tracks[0].ID, all.Tracks[1].ID
	add("statements", `{"track_id":"`+open+`","code":"ps-1","title":"Shown","body":"b","published":true}`)
	add("statements", `{"track_id":"`+open+`","code":"PS-2","title":"SECRETDRAFT","body":"b","published":false}`)
	add("statements", `{"track_id":"`+hidden+`","code":"PS-3","title":"SECRETTRACK","body":"b","published":true}`)
	add("timeline", `{"title":"Later","starts_at":"2027-02-02T10:00:00+05:30","published":true}`)
	add("timeline", `{"title":"Sooner","starts_at":"2027-02-01T10:00:00+05:30","ends_at":"2027-02-01T12:00:00+05:30","published":true}`)
	add("faq", `{"question":"SECRETQ","answer":"a","published":false}`)
	want(t, call(chief, "PUT", "/api/admin/event", `{"registration_opens_at":"2027-01-01T00:00:00Z","registration_closes_at":"2027-01-10T00:00:00Z","bar_text":"SECRETBAR","bar_on":false}`), 200, "")
	ask := func(list string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/event", `{"registration_opens_at":"2027-01-01T00:00:00Z","registration_closes_at":"2027-01-10T00:00:00Z","bar_text":"SECRETBAR","bar_on":false,"queries":`+list+`}`)
	}
	for _, bad := range []string{`"x"`, `[{"name":"","phone":"98765 43210"}]`, `[{"name":"A"}]`, `[{"name":"A","phone":"call me"}]`, `[{"name":"A","email":"a@b"}]`, `[{"name":"A","email":"a@b.com\" x"}]`} {
		want(t, ask(bad), 422, "bad_query")
	}
	want(t, ask(`[{"name":" Asha ","phone":"+91 98765 43210","email":"Asha@Example.com"}]`), 200, "")
	want(t, ask(`null`), 200, "") // not mentioned: stays
	defer func() { want(t, ask(`[]`), 200, "") }()
	for _, c := range []*http.Cookie{nil, student, chief} {
		w := call(c, "GET", "/api/content", "")
		if !strings.Contains(strings.ReplaceAll(w.Body.String(), `": "`, `":"`), `"name":"Asha"`) || !strings.Contains(w.Body.String(), "asha@example.com") {
			t.Errorf("the contact is missing: %s", w.Body)
		}
		if strings.Contains(w.Body.String(), "SECRET") || strings.Contains(w.Body.String(), "Hidden") {
			t.Fatalf("a draft is public: %s", w.Body)
		}
	}
	got := visit(nil, "/api/content")
	if len(got.Tracks) != 1 || len(got.Statements) != 1 || got.Statements[0].Code != "PS-1" || got.Timeline[0].Title != "Sooner" || got.Event.Opens == nil {
		t.Errorf("visitors see %+v", got)
	}
	// An edit shows at once, and an unchanged page costs nothing to ask for again.
	w := call(nil, "GET", "/api/content", "")
	tag := w.Header().Get("ETag")
	if w := call(nil, "GET", "/api/content", "", func(r *http.Request) { r.Header.Set("If-None-Match", tag) }); w.Code != 304 || w.Body.Len() != 0 {
		t.Errorf("asked again: %d", w.Code)
	}
	want(t, call(chief, "PUT", "/api/admin/content/tracks/"+open, `{"name":"Renamed","published":true}`), 200, "")
	if visit(nil, "/api/content").Tracks[0].Name != "Renamed" {
		t.Error("an edit did not show")
	}
	want(t, call(chief, "PUT", "/api/admin/order/tracks", `{"ids":["`+hidden+`","`+open+`"]}`), 200, "")
	if visit(chief, "/api/admin/content").Tracks[0].ID != hidden {
		t.Error("the order did not change")
	}
	for _, x := range [][3]string{
		{"tracks", `{"name":"renamed"}`, "already_used"}, {"tracks", `{"name":"  "}`, "bad_content"}, {"tracks", `{"name":"` + strings.Repeat("x", 61) + `"}`, "bad_content"},
		{"statements", `{"track_id":"` + open + `","code":"PS-1","title":"t","body":"b"}`, "already_used"}, {"statements", `{"track_id":"` + open + `","code":"P 1","title":"t","body":"b"}`, "bad_content"},
		{"statements", `{"track_id":"00000000-0000-4000-8000-000000000000","code":"X","title":"t","body":"b"}`, "bad_content"}, {"statements", `{"track_id":"","code":"X","title":"t","body":"b"}`, "bad_content"},
		{"timeline", `{"title":"x","starts_at":"2027-02-02T10:00:00Z","ends_at":"2027-02-01T10:00:00Z"}`, "bad_content"}, {"timeline", `{"title":"x","starts_at":"soon"}`, "bad_request"},
		{"users", `{}`, "not_found"}, {"faq", `{"question":"q","answer":"a","position":9}`, "bad_request"},
	} {
		if w := call(chief, "POST", "/api/admin/content/"+x[0], x[1]); code(w) != x[2] {
			t.Errorf("%s %s: %d %s, want %s", x[0], x[1], w.Code, w.Body, x[2])
		}
	}
	want(t, call(chief, "PUT", "/api/admin/event", `{"registration_opens_at":"2027-01-10T00:00:00Z","registration_closes_at":"2027-01-01T00:00:00Z"}`), 422, "bad_content")
	want(t, call(chief, "DELETE", "/api/admin/content/tracks/"+open, `{}`), 409, "in_use")
	want(t, call(chief, "DELETE", "/api/admin/content/faq/"+all.Tracks[0].ID, `{}`), 404, "not_found")
	want(t, call(chief, "DELETE", "/api/admin/content/statements/"+got.Statements[0].ID, `{}`), 200, "")
	if n := len(visit(nil, "/api/content").Statements); n != 0 {
		t.Errorf("%d statements left", n)
	}
	// With Redis down, many visitors at once still get an answer, and edits still show within seconds.
	broken := newApp(server.cfg, server.db, redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1})).handler()
	var wg sync.WaitGroup
	for range 200 {
		wg.Go(func() {
			w := httptest.NewRecorder()
			broken.ServeHTTP(w, httptest.NewRequest("GET", "/api/content", nil))
			if w.Code != 200 || !strings.Contains(w.Body.String(), "Renamed") {
				t.Errorf("without Redis: %d", w.Code)
			}
		})
	}
	wg.Wait()
}

// ---- distance

type countedConn struct {
	net.Conn
	sent *atomic.Int64
}

func (c countedConn) Write(b []byte) (int, error) { c.sent.Add(1); return c.Conn.Write(b) }

// The database may be far away, so what a request costs is mostly how often it has to ask.
func TestRoundTrips(t *testing.T) {
	var sent atomic.Int64
	cfg := server.db.Config()
	dial := cfg.ConnConfig.DialFunc
	cfg.ConnConfig.DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
		c, err := dial(ctx, network, addr)
		return countedConn{c, &sent}, err
	}
	cfg.MaxConns, cfg.MinIdleConns = 1, 0
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	far := newApp(server.cfg, db, redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1})).handler()
	student, _ := login(t, "participant")
	chief, _ := login(t, "admin")
	for _, x := range []struct {
		path string
		as   *http.Cookie
		most int64
	}{{"/api/me", student, 2}, {"/api/admin/people?search=a", chief, 2}, {"/api/admin/content", chief, 2}, {"/api/admin/log", chief, 2}, {"/api/team", student, 2}, {"/api/admin/rounds/0/teams", chief, 2}} {
		for try := range 2 { // the first try also learns the statements
			r := httptest.NewRequest("GET", x.path, nil)
			r.AddCookie(x.as)
			w, before := httptest.NewRecorder(), sent.Load()
			far.ServeHTTP(w, r)
			if n := sent.Load() - before; w.Code != 200 || (try == 1 && n > x.most) {
				t.Errorf("%s: status %d, %d trips, want at most %d", x.path, w.Code, n, x.most)
			}
		}
	}
}

// Runs last by name: nothing above may have put private details in the logs.
func TestZLogsHoldNothingPrivate(t *testing.T) {
	logs.Lock()
	defer logs.Unlock()
	b, _ := io.ReadAll(&logs.Buffer)
	for _, s := range []string{"vit.ac.in", "vitstudent", "24BCE", "hidden-value", "yantra_session", "it's a test"} {
		if i := strings.Index(string(b), s); i >= 0 {
			t.Errorf("the logs contain %q: %s", s, b[max(0, i-200):min(len(b), i+100)])
		}
	}
	if len(b) == 0 {
		t.Error("no logs at all")
	}
}

func TestStatementCodesComeFromTheTrack(t *testing.T) {
	ctx := context.Background()
	chief, _ := login(t, "admin")
	for name, letters := range map[string]string{"AI": "AI", "Healthcare": "H", "Smart Cities": "SC", "Internet of Things": "IT", "Food and Water": "FW", "Agri-Tech": "AT", "AI & Robotics": "AR", "One Two Three Four Five": "OTTF", "5G": "5G", "of the": "PS", "!!": "PS"} {
		var got string
		if err := owner.QueryRow(ctx, `select app.track_letters($1)`, name).Scan(&got); err != nil || got != letters {
			t.Errorf("%q gives %q, want %q (%v)", name, got, letters, err)
		}
	}
	save := func(kind, body string) {
		t.Helper()
		want(t, call(chief, "POST", "/api/admin/content/"+kind, body), 200, "")
	}
	save("tracks", `{"name":"Quiet Xylophones","published":true}`)
	save("tracks", `{"name":"Quick Xrays","published":true}`)
	find := func(q string, arg string) (v string) {
		t.Helper()
		if err := owner.QueryRow(ctx, q, arg).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return
	}
	track := func(n string) string { return find(`select id::text from app.tracks where name = $1`, n) }
	codeFor := func(title string) string { return find(`select code from app.statements where title = $1`, title) }
	one, two := track("Quiet Xylophones"), track("Quick Xrays")
	add := func(tr, title string) {
		t.Helper()
		save("statements", `{"track_id":"`+tr+`","title":"`+title+`","body":"b","published":false}`)
	}
	add(one, "qx first")
	add(two, "qx second") // the same letters carry on counting, so no code is used twice
	var wg sync.WaitGroup
	for i := range 6 {
		wg.Go(func() { add(one, fmt.Sprintf("qx together %d", i)) })
	}
	wg.Wait()
	if a, b, n := codeFor("qx first"), codeFor("qx second"), find(`select count(distinct code)::text from app.statements where code like $1`, "QX-%"); a != "QX-01" || b != "QX-02" || n != "8" {
		t.Errorf("got %s, %s and %s codes", a, b, n)
	}
	// Editing keeps the code; another track brings a new one.
	sid := find(`select id::text from app.statements where title = $1`, "qx first")
	want(t, call(chief, "PUT", "/api/admin/content/statements/"+sid, `{"track_id":"`+one+`","title":"qx first","body":"changed","published":false}`), 200, "")
	if c := codeFor("qx first"); c != "QX-01" {
		t.Errorf("an edit changed the code to %s", c)
	}
	save("tracks", `{"name":"Zoology","published":true}`)
	want(t, call(chief, "PUT", "/api/admin/content/statements/"+sid, `{"track_id":"`+track("Zoology")+`","title":"qx first","body":"changed","published":false}`), 200, "")
	if c := codeFor("qx first"); c != "Z-01" {
		t.Errorf("moving it gave %s", c)
	}
	if _, err := owner.Exec(ctx, `with s as (delete from app.statements where title like 'qx %') select`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `delete from app.tracks where name in ('Quiet Xylophones', 'Quick Xrays', 'Zoology')`); err != nil {
		t.Fatal(err)
	}
}
