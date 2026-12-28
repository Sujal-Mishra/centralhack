package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xuri/excelize/v2"
)

// ---- a whole event, from the first team to the certificates

type J = map[string]any

func text(v any) string { b, _ := json.Marshal(v); return string(b) }

func get(t *testing.T, c *http.Cookie, path string) J {
	t.Helper()
	w := call(c, "GET", path, "")
	want(t, w, 200, "")
	var v any
	json.Unmarshal(w.Body.Bytes(), &v)
	if m, ok := v.(J); ok {
		return m
	}
	return J{"list": v}
}

func at(v any, path ...any) any {
	for _, p := range path {
		switch k := p.(type) {
		case string:
			m, _ := v.(J)
			v = m[k]
		case int:
			l, _ := v.([]any)
			if k >= len(l) {
				return nil
			}
			v = l[k]
		}
	}
	return v
}

func size(v any) int { l, _ := v.([]any); return len(l) }

type fakeWeb func(*http.Request) (*http.Response, error)

func (f fakeWeb) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func entrant2(t *testing.T, gender string) (*http.Cookie, string) {
	t.Helper()
	c, id := login(t, "participant")
	exec(t, `update app.users set gender = $2, reg_no = $3, name = $4, phone = '9876543210' where id = $1`, id, gender, fmt.Sprintf("23XYZ%04d", next()), fmt.Sprintf("Person %d 23XYZ0000", next()))
	return c, id
}

func value(t *testing.T, sql string, args ...any) (s string) {
	t.Helper()
	if err := owner.QueryRow(context.Background(), sql, args...).Scan(&s); err != nil {
		t.Fatal(sql, err)
	}
	return
}

func openRegistration(t *testing.T) {
	exec(t, `update app.event set registration_opens_at = now() - interval '1 day', registration_closes_at = now() + interval '1 day'`)
}

func schedule(t *testing.T, n int, opens, closes string) {
	exec(t, `update app.rounds set opens_at = now() + $2::interval, closes_at = now() + $3::interval where n = $1`, n, opens, closes)
}

const drive = `"https://drive.google.com/file/d/abc/view"`

func words(n int) string { return strings.TrimSpace(strings.Repeat("word ", n)) }

func TestWholeEvent(t *testing.T) {
	ctx := context.Background()
	chief, _ := login(t, "admin")
	opened := map[string]string{} // what the outside world answers for each path
	server.web = fakeWeb(func(r *http.Request) (*http.Response, error) {
		res := func(code int, to string) *http.Response {
			h := http.Header{}
			if to != "" {
				h.Set("Location", to)
			}
			return &http.Response{StatusCode: code, Header: h, Body: http.NoBody, Request: r}
		}
		if !checkedHosts[r.URL.Hostname()] {
			t.Errorf("the server visited %s", r.URL)
		}
		switch opened[r.URL.Path] {
		case "private":
			return res(302, "https://accounts.google.com/signin"), nil
		case "gone":
			return res(404, ""), nil
		case "inside":
			return res(302, "http://169.254.169.254/latest"), nil
		case "down":
			return nil, errors.New("no route")
		}
		return res(200, ""), nil
	})
	track := func(name string) (id, statement string) {
		id = value(t, `insert into app.tracks (name, published, position) values ($1, true, 100) returning id::text`, name)
		return id, value(t, `insert into app.statements (track_id, code, title, body, published) values ($1, $2, 'T', 'b', true) returning id::text`, id, "EV-"+name)
	}
	trackA, stA := track("AA")
	trackB, stB := track("BB")
	hidden := value(t, `insert into app.statements (track_id, code, title, body, published) values ($1, 'EV-HID', 'T', 'b', false) returning id::text`, trackA)

	// ---- teams
	lead, leadID := entrant2(t, "man")
	create := func(c *http.Cookie, name, st string) *httptest.ResponseRecorder {
		return call(c, "POST", "/api/team", text(J{"name": name, "statement_id": st}))
	}
	exec(t, `update app.event set registration_opens_at = null`)
	want(t, create(lead, "ALPHA", stA), 409, "registration_closed")
	openRegistration(t)
	bare, _ := login(t, "participant")
	want(t, create(bare, "ALPHA", stA), 409, "profile_first")
	want(t, create(lead, "A", stA), 422, "bad_team_name")
	want(t, create(lead, "<B>X</B>", stA), 422, "bad_team_name")
	want(t, create(lead, "ALPHA", hidden), 422, "pick_statement")
	want(t, create(lead, "ALPHA", "x"), 422, "pick_statement")
	want(t, create(lead, "  alpha   one ", stA), 200, "")
	want(t, create(lead, "OTHER", stA), 409, "has_team")
	mine := get(t, lead, "/api/team")
	code1 := at(mine, "team", "code").(string)
	if at(mine, "team", "name") != "ALPHA ONE" || len(code1) != 8 || at(mine, "team", "lead") != true || strings.Contains(text(mine), "23XYZ0000") {
		t.Fatalf("team is %s", text(mine))
	}
	rival, _ := entrant2(t, "woman")
	want(t, create(rival, "Alpha One", stA), 409, "team_name_taken")
	join := func(c *http.Cookie, code string) *httptest.ResponseRecorder {
		return call(c, "POST", "/api/team/join", text(J{"code": code}))
	}
	want(t, join(rival, "ZZZZZZZZ"), 404, "bad_code")

	// Many people use the last places at the same moment: exactly five end up in the team.
	var wg sync.WaitGroup
	var mu sync.Mutex
	in, inID := []*http.Cookie{}, []string{}
	for range 12 {
		c, id := entrant2(t, "man")
		wg.Go(func() {
			w := join(c, strings.ToLower(code1))
			mu.Lock()
			defer mu.Unlock()
			if w.Code == 200 {
				in, inID = append(in, c), append(inID, id)
			} else if code(w) != "team_full" {
				t.Errorf("join: %s", w.Body)
			}
		})
	}
	wg.Wait()
	if len(in) != 4 || size(at(get(t, lead, "/api/team"), "team", "members")) != 5 {
		t.Fatalf("%d joined", len(in))
	}
	want(t, call(in[0], "DELETE", "/api/team/members/"+inID[1], `{}`), 403, "lead_only")
	want(t, call(in[0], "POST", "/api/team/code", `{}`), 403, "lead_only")
	want(t, call(in[0], "PUT", "/api/team/statement", text(J{"statement_id": stB})), 403, "lead_only")
	want(t, call(in[0], "PUT", "/api/team/rounds/0", `{"description":"","links":{}}`), 403, "lead_only")
	want(t, call(lead, "DELETE", "/api/team/members/"+leadID, `{}`), 409, "lead_stays")
	want(t, call(lead, "POST", "/api/team/leave", `{}`), 409, "lead_stays")
	want(t, call(chief, "PUT", "/api/admin/people/role", text(J{"email": value(t, `select email from app.users where id = $1`, leadID), "role": "judge"})), 409, "in_a_team")
	want(t, call(lead, "POST", "/api/team/code", `{}`), 200, "")
	want(t, call(in[0], "POST", "/api/team/leave", `{}`), 200, "")
	want(t, join(rival, code1), 404, "bad_code") // the old code stopped working
	code1 = at(get(t, lead, "/api/team"), "team", "code").(string)

	// ---- Round 0
	send := func(c *http.Cookie, n, count int, links string) *httptest.ResponseRecorder {
		return call(c, "PUT", fmt.Sprintf("/api/team/rounds/%d", n), `{"description":"`+words(count)+`","links":{`+links+`}}`)
	}
	want(t, send(lead, 0, 250, `"ppt":`+drive), 409, "round_not_open")
	schedule(t, 0, "-1 hour", "1 hour")
	want(t, send(lead, 0, 250, `"ppt":`+drive), 422, "team_woman")
	want(t, join(rival, code1), 200, "")
	for count, c := range map[int]string{99: "word_count", 100: "missing_link", 300: "missing_link", 301: "word_count", 0: "word_count"} {
		link := `"ppt":` + drive
		if c == "missing_link" { // the length is fine, so it asks for the link next
			link = ""
		}
		want(t, send(lead, 0, count, link), 422, c)
	}
	want(t, send(lead, 0, 250, ``), 422, "missing_link")
	for _, bad := range []string{"http://drive.google.com/x", "https://drive.google.com.evil.com/x", "https://evil.com/drive.google.com/", "javascript:alert(1)", "https://drive.google.com/a b", `https://drive.google.com/\"x`, "https://user@drive.google.com/x"} {
		want(t, send(lead, 0, 250, `"ppt":"`+bad+`"`), 422, "bad_link")
	}
	for path, c := range map[string]string{"private": "link_private", "gone": "link_dead"} {
		opened["/"+path] = path
		want(t, send(lead, 0, 250, `"ppt":"https://drive.google.com/`+path+`"`), 422, c)
	}
	opened["/inside"], opened["/down"] = "inside", "down"
	want(t, send(lead, 0, 250, `"ppt":"https://drive.google.com/inside"`), 200, "") // the redirect was not followed
	want(t, send(lead, 0, 200, `"ppt":"https://drive.google.com/down"`), 200, "")
	want(t, send(lead, 0, 300, `"ppt":`+drive), 200, "")
	if n := value(t, `select count(*)::text from app.submissions`); n != "1" {
		t.Errorf("%s submissions after sending three times", n)
	}
	for _, x := range [][2]string{{"DELETE", "members/" + inID[1]}, {"POST", "code"}} {
		want(t, call(lead, x[0], "/api/team/"+x[1], `{}`), 409, "team_locked")
	}
	want(t, call(in[1], "POST", "/api/team/leave", `{}`), 409, "team_locked")
	want(t, call(lead, "PUT", "/api/team/statement", text(J{"statement_id": stB})), 409, "team_locked")
	late, _ := entrant2(t, "man")
	want(t, join(late, code1), 409, "team_locked")

	// Seven more teams, one of which sends nothing.
	type squad struct {
		lead     *http.Cookie
		id, name string
	}
	squads := []squad{{lead, value(t, `select id::text from app.teams where name = 'ALPHA ONE'`), "ALPHA ONE"}}
	for i, name := range []string{"BETA", "GAMMA", "DELTA", "EPSILON", "ZETA", "ETA", "=SUM(A1)"} {
		if name == "=SUM(A1)" {
			name = "THETA"
		}
		l, id := entrant2(t, "woman")
		m, _ := entrant2(t, "man")
		want(t, create(l, name, []string{stA, stB}[i%2]), 200, "")
		if name == "BETA" {
			want(t, send(l, 0, 250, `"ppt":`+drive), 422, "team_small")
			exec(t, `update app.users set name = '=HYPERLINK("http://evil.example")' where id = $1`, id)
		}
		want(t, join(m, at(get(t, l, "/api/team"), "team", "code").(string)), 200, "")
		if name != "THETA" {
			want(t, send(l, 0, 250, `"ppt":`+drive), 200, "")
		}
		squads = append(squads, squad{l, value(t, `select id::text from app.teams where name = $1`, name), name})
	}
	theta := squads[7]

	// ---- files
	slides := func(names ...string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for _, n := range names {
			z.Create(n)
		}
		z.Close()
		return b.Bytes()
	}
	want(t, file(chief, "x.pptx", []byte("MZ not slides")), 422, "bad_file")
	want(t, file(chief, "x.pptx", slides("word/document.xml")), 422, "bad_file")
	want(t, file(chief, "x.pptx", slides("ppt/presentation.xml", "ppt/vbaProject.bin")), 422, "bad_file")
	want(t, file(chief, "x.svg", []byte(`<svg onload="alert(1)"/>`)), 422, "bad_file")
	want(t, file(chief, "x.pdf", append([]byte("%PDF-"), make([]byte, maxFile)...)), 413, "file_large")
	w := file(chief, "../../R0%0d%0aX:%20y.exe", slides("ppt/presentation.xml"))
	want(t, w, 200, "")
	var added struct{ ID string }
	json.Unmarshal(w.Body.Bytes(), &added)
	settings := func(n int, change J) *httptest.ResponseRecorder {
		p := J{"name": fmt.Sprintf("Round %d", n), "opens_at": time.Now().Add(-time.Hour), "closes_at": time.Now().Add(time.Hour), "disqualify_late": true, "fields": []J{{"key": "ppt", "label": "Slides", "kind": "drive", "required": true}}}
		for k, v := range change {
			p[k] = v
		}
		return call(chief, "PUT", fmt.Sprintf("/api/admin/rounds/%d", n), text(p))
	}
	want(t, settings(0, J{"fields": []J{}}), 422, "round0_ppt")
	want(t, settings(0, J{"closes_at": time.Now().Add(-2 * time.Hour)}), 422, "bad_content")
	want(t, settings(0, J{"template_id": added.ID}), 200, "")
	w = call(squads[1].lead, "GET", "/api/rounds/0/template", "")
	if w.Code != 200 || !strings.HasSuffix(w.Header().Get("Content-Disposition"), ".pptx") || strings.ContainsAny(w.Header().Get("Content-Disposition"), "\r\n/") {
		t.Errorf("template: %d %v", w.Code, w.Header())
	}
	want(t, call(late, "GET", "/api/rounds/0/template", ""), 404, "not_found") // not in a team

	// ---- the deadline, qualifying and publishing
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 409, "round_still_open")
	schedule(t, 0, "-2 hour", "-1 second")
	want(t, send(lead, 0, 250, `"ppt":`+drive), 409, "round_closed")
	if _, err := server.db.Exec(ctx, `select app.apply_deadlines()`); err != nil {
		t.Fatal(err)
	}
	state := func(s squad, n int) string {
		return value(t, `select state from app.entries where team_id = $1 and round_n = $2`, s.id, n)
	}
	if state(theta, 0) != "disqualified" || state(squads[0], 0) != "active" {
		t.Error("the deadline rule went wrong")
	}
	want(t, settings(0, J{"closes_at": time.Now().Add(time.Hour), "template_id": added.ID}), 200, "") // more time lets them back in
	if state(theta, 0) != "active" {
		t.Error("a later deadline did not let the team back in")
	}
	schedule(t, 0, "-2 hour", "-1 second")
	want(t, call(squads[2].lead, "POST", "/api/team/code", `{}`), 409, "team_locked")
	qualify := func(n int, yes bool, list ...squad) *httptest.ResponseRecorder {
		all := []string{}
		for _, s := range list {
			all = append(all, s.id)
		}
		return call(chief, "PUT", fmt.Sprintf("/api/admin/rounds/%d/qualified", n), text(J{"teams": all, "qualified": yes}))
	}
	want(t, qualify(0, true, squads[:7]...), 200, "")
	want(t, qualify(0, false, squads[6]), 200, "")
	if s := text(get(t, lead, "/api/team")); strings.Contains(s, "qualified") {
		t.Errorf("a result shows before it is published: %s", s)
	}
	want(t, call(chief, "POST", "/api/admin/rounds", text(J{"name": "Round 1", "fields": []J{{"key": "git", "label": "Code", "kind": "github", "required": true}, {"key": "live", "label": "Live site", "kind": "link", "required": false}}, "opens_at": time.Now().Add(-time.Hour), "closes_at": time.Now().Add(time.Hour)})), 200, "")
	if s := text(get(t, lead, "/api/team")); strings.Contains(s, "Round 1") {
		t.Errorf("Round 1 gives the result away: %s", s)
	}
	want(t, send(lead, 1, 5, `"git":"https://github.com/a/b"`), 409, "not_in_round")
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 200, "")
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 409, "already_published")
	want(t, settings(0, nil), 409, "already_published")
	// ---- hardware: only for a problem statement that needs it, only by the lead, only after qualifying Round 0
	ask := func(c *http.Cookie, items ...J) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/team/hardware", text(J{"items": append([]J{}, items...)}))
	}
	board0 := J{"name": " arduino  uno ", "quantity": 2}
	if at(get(t, lead, "/api/team"), "team", "hardware") != nil {
		t.Error("hardware is offered though the problem statement does not need it")
	}
	want(t, ask(lead, board0), 409, "hardware_closed")
	exec(t, `update app.statements set hardware = true`)
	want(t, ask(squads[6].lead, board0), 409, "hardware_closed") // did not qualify
	want(t, ask(in[1], board0), 403, "lead_only")
	want(t, ask(chief, board0), 403, "forbidden")
	for _, bad := range []J{{"name": "X", "quantity": 1}, {"name": "WIRE", "quantity": 0}, {"name": "WIRE", "quantity": 1000}, {"name": strings.Repeat("x", 81), "quantity": 1}} {
		want(t, ask(lead, bad), 422, "bad_hardware")
	}
	want(t, ask(lead, board0, J{"name": "ARDUINO UNO", "quantity": 1}), 422, "hardware_twice")
	want(t, call(lead, "PUT", "/api/team/hardware", `{}`), 422, "bad_hardware")
	want(t, ask(lead, board0), 200, "")
	want(t, ask(lead), 200, "") // taken back
	if at(get(t, lead, "/api/team"), "team", "hardware", "at") != nil {
		t.Error("an empty list did not take the request back")
	}
	want(t, ask(lead, board0, J{"name": "=sum(1)", "quantity": 1}), 200, "")
	if h := at(get(t, in[1], "/api/team"), "team", "hardware"); at(h, "open") != true || at(h, "items", 0, "name") != "ARDUINO UNO" || at(h, "items", 0, "quantity") != 2.0 {
		t.Errorf("a member sees %s", text(h))
	}
	if h := at(get(t, chief, "/api/admin/hardware"), "list", 0); at(h, "name") != "ALPHA ONE" || at(h, "phone") != "9876543210" || size(at(h, "items")) != 2 {
		t.Errorf("admins see %s", text(h))
	}
	for _, c := range []*http.Cookie{lead, in[1], squads[1].lead} {
		if s := text(get(t, c, "/api/team")); strings.Contains(s, "9876543210") {
			t.Error("a team page shows mobile numbers")
		}
	}
	if at(get(t, lead, "/api/team"), "team", "rounds", 0, "state") != "qualified" || at(get(t, squads[6].lead, "/api/team"), "team", "rounds", 0, "state") != "not_qualified" || at(get(t, theta.lead, "/api/team"), "team", "rounds", 0, "state") != "disqualified" {
		t.Error("published results are wrong")
	}

	// ---- Round 1
	want(t, send(squads[6].lead, 1, 5, `"git":"https://github.com/a/b"`), 409, "not_in_round")
	want(t, send(lead, 1, 5, `"git":"https://gitlab.com/a/b"`), 422, "bad_link")
	for _, s := range squads[:6] {
		want(t, send(s.lead, 1, 5, `"git":"https://github.com/a/b","live":"https://example.com/x?y=1","junk":"x"`), 200, "")
	}
	if strings.Contains(value(t, `select links::text from app.submissions where round_n = 1 limit 1`), "junk") {
		t.Error("an extra field was stored")
	}
	want(t, qualify(0, false, squads[0]), 409, "team_moved_on")

	open := func(yes bool) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/rounds/1/marks", text(J{"open": yes}))
	}
	// A new round comes with a template and criteria; an admin can still set others.
	if value(t, `select (template_id is not null)::text || ' ' || (select sum((c->>'max')::int) from app.rubrics, jsonb_array_elements(criteria) c where round_n = 1) from app.rounds where n = 1`) != "true 100" {
		t.Error("Round 1 did not come with its template and criteria")
	}
	exec(t, `delete from app.rubrics where round_n = 1`)
	want(t, open(true), 409, "rubric_first")
	// One round at a time, and only after the earlier one is published.
	exec(t, `update app.rounds set published_at = null where n = 0`)
	want(t, open(true), 409, "publish_first")
	exec(t, `update app.rounds set marks_open = true where n = 0`)
	want(t, open(true), 409, "other_round_open")
	exec(t, `update app.rounds set marks_open = false, published_at = now() where n = 0`)
	want(t, call(chief, "PUT", "/api/admin/rounds/1/rubric", `[{"key":"a","name":"Idea","max":0}]`), 422, "bad_rubric")
	want(t, call(chief, "PUT", "/api/admin/rounds/1/rubric", `[{"key":"a","name":"SECRETIDEA","max":10},{"key":"b","name":"Build","max":20}]`), 200, "")
	var judges []*http.Cookie
	var judgeIDs []string
	for range 4 {
		c, id := login(t, "judge")
		judges, judgeIDs = append(judges, c), append(judgeIDs, id)
	}
	panel := func(name, tr string, who ...string) *httptest.ResponseRecorder {
		people := []J{{"name": "Named Only", "email": ""}} // no login yet
		for _, id := range who {
			people = append(people, J{"name": "Judge", "email": value(t, `select email from app.users where id = $1`, id)})
		}
		return call(chief, "POST", "/api/admin/rounds/1/panels", text(J{"name": name, "room": "R" + name, "track_id": tr, "judges": people}))
	}
	want(t, panel("A1", trackA, judgeIDs[0], judgeIDs[1]), 200, "")
	want(t, panel("A2", trackA, judgeIDs[0]), 409, "judge_busy")
	want(t, panel("A2", trackA, leadID), 409, "judge_other_role")
	want(t, panel("A2", trackA, judgeIDs[2], judgeIDs[2]), 409, "judge_twice")
	want(t, panel("A2", trackA, judgeIDs[2]), 200, "")
	want(t, panel("A2", trackA), 409, "already_used")
	want(t, panel("B1", trackB, judgeIDs[3]), 200, "")
	// Only teams that submitted go to panels when the round says so. Turning it on takes the others off.
	only := func(yes bool) *httptest.ResponseRecorder {
		var p J
		json.Unmarshal([]byte(value(t, `select jsonb_build_object('name', name, 'opens_at', opens_at, 'closes_at', closes_at, 'fields', fields, 'disqualify_late', disqualify_late, 'template_id', template_id)::text from app.rounds where n = 1`)), &p)
		p["submitted_only"] = yes
		return call(chief, "PUT", "/api/admin/rounds/1", text(p))
	}
	missing := squads[0].id
	held := value(t, `select to_jsonb(s)::text from app.submissions s where round_n = 1 and team_id = $1`, missing)
	exec(t, `delete from app.submissions where round_n = 1 and team_id = $1`, missing)
	want(t, call(chief, "POST", "/api/admin/rounds/1/distribute", `{}`), 200, "")
	if n := value(t, `select count(*)::text from app.allotments where round_n = 1`); n != "6" {
		t.Errorf("without the setting %s teams went to panels", n)
	}
	if w := only(true); w.Code != 200 || !strings.Contains(w.Body.String(), `"taken_off": 1`) {
		t.Errorf("turning it on: %d %s", w.Code, w.Body)
	}
	exec(t, `delete from app.allotments where round_n = 1`)
	if w := call(chief, "POST", "/api/admin/rounds/1/distribute", `{}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"not_submitted": 1`) {
		t.Errorf("sharing out: %d %s", w.Code, w.Body)
	}
	waiting := get(t, chief, "/api/admin/rounds/1/panels")
	if at(waiting, "submitted_only") != true || size(at(waiting, "unplaced")) != 1 || at(waiting, "unplaced", 0, "id") != missing || at(waiting, "unplaced", 0, "sent") != false {
		t.Errorf("who is left: %s", text(at(waiting, "unplaced")))
	}
	want(t, call(chief, "PUT", "/api/admin/rounds/1/move", text(J{"team": missing, "panel": at(waiting, "panels", 0, "id"), "before": nil})), 409, "team_not_submitted")
	exec(t, `insert into app.submissions select * from jsonb_populate_record(null::app.submissions, $1::jsonb)`, held)
	// Those that do not match the template can be left out too, but an admin may still place one by hand.
	exec(t, `delete from app.allotments where round_n = 1`)
	exec(t, `update app.rounds set deck_check = '{"slides":[{"name":"x"}],"accept":true,"no_panel":true}' where n = 1`)
	exec(t, `update app.submissions set deck = 'wrong' where round_n = 1 and team_id = $1`, missing)
	if w := call(chief, "POST", "/api/admin/rounds/1/distribute", `{}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"unmatched": 1`) {
		t.Errorf("leaving out what does not match: %d %s", w.Code, w.Body)
	}
	waiting = get(t, chief, "/api/admin/rounds/1/panels")
	if at(waiting, "no_panel") != true || size(at(waiting, "unplaced")) != 1 || at(waiting, "unplaced", 0, "id") != missing || at(waiting, "unplaced", 0, "wrong") != true {
		t.Errorf("who is left out: %s", text(at(waiting, "unplaced")))
	}
	want(t, call(chief, "PUT", "/api/admin/rounds/1/move", text(J{"team": missing, "panel": at(waiting, "panels", 0, "id"), "before": nil})), 200, "")
	// Once it sends one that matches while marks are open, it joins a panel by itself.
	exec(t, `delete from app.allotments where round_n = 1 and team_id = $1`, missing)
	was := value(t, `select marks_open::text from app.rounds where n = 1`)
	exec(t, `update app.rounds set marks_open = true where n = 1`)
	exec(t, `update app.submissions set deck = 'wrong' where round_n = 1 and team_id = $1`, missing)
	if n := value(t, `select count(*)::text from app.allotments where round_n = 1 and team_id = $1`, missing); n != "0" {
		t.Error("one that still does not match was placed")
	}
	exec(t, `update app.submissions set deck = 'followed' where round_n = 1 and team_id = $1`, missing)
	if n := value(t, `select count(*)::text from app.allotments where round_n = 1 and team_id = $1`, missing); n != "1" {
		t.Error("it matches now but was not placed")
	}
	on1 := func() string {
		return value(t, `select count(*)::text from app.allotments where round_n = 1 and team_id = $1`, missing)
	}
	// It leaves the panel if it then sends one that does not match, unless somebody has marked it.
	exec(t, `update app.submissions set deck = 'wrong' where round_n = 1 and team_id = $1`, missing)
	if on1() != "0" {
		t.Error("it no longer matches but kept its panel")
	}
	exec(t, `update app.rounds set marks_open = $1::text::boolean where n = 1`, was)
	// The tick on the Panels page.
	aside := func(on string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/rounds/1/apart", `{"on":`+on+`}`)
	}
	want(t, aside(`"x"`), 400, "")
	want(t, aside("null"), 400, "bad_request")
	want(t, call(judges[0], "PUT", "/api/admin/rounds/1/apart", `{"on":true}`), 403, "")
	want(t, aside("false"), 200, "")
	if on1() != "1" {
		t.Error("with the tick off it did not get a panel")
	}
	if w := aside("true"); w.Code != 200 || !strings.Contains(w.Body.String(), `"unmatched_off": 1`) || on1() != "0" {
		t.Errorf("the tick did not take it off: %d %s", w.Code, w.Body)
	}
	if b := get(t, chief, "/api/admin/rounds/1/panels"); at(b, "auto") != true || at(b, "no_panel") != true || at(b, "checked") != true {
		t.Error("the board does not show the tick")
	}
	want(t, call(chief, "PUT", "/api/admin/rounds/1/auto", `{"on":false}`), 200, "")
	if b := get(t, chief, "/api/admin/rounds/1/panels"); at(b, "no_panel") != false {
		t.Error("letting everyone on left the other tick on")
	}
	exec(t, `update app.rounds set submitted_only = true, auto_panels = false, deck_check = null where n = 1`)
	want(t, aside("true"), 409, "check_first")
	exec(t, `update app.submissions set deck = null where round_n = 1`)
	exec(t, `delete from app.allotments where round_n = 1`)
	want(t, call(chief, "POST", "/api/admin/rounds/1/distribute", `{}`), 200, "")
	// The switch on the Panels page: before marks entry opens, teams join as they submit, and a new panel takes those waiting.
	auto := func(on string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/rounds/1/auto", `{"on":`+on+`}`)
	}
	count := func(where string) string {
		return value(t, `select count(*)::text from app.allotments a where round_n = 1 and `+where)
	}
	want(t, auto("null"), 400, "bad_request")
	want(t, auto("false"), 200, "")
	exec(t, `delete from app.submissions where round_n = 1 and team_id = $1`, missing)
	exec(t, `insert into app.submissions select * from jsonb_populate_record(null::app.submissions, $1::jsonb)`, held)
	exec(t, `delete from app.allotments where round_n = 1`)
	exec(t, `delete from app.submissions where round_n = 1 and team_id = $1`, missing)
	if w := auto("true"); w.Code != 200 || count("true") != "5" {
		t.Errorf("switching on: %d %s, %s on panels", w.Code, w.Body, count("true"))
	}
	if b := get(t, chief, "/api/admin/rounds/1/panels"); at(b, "auto") != true || size(at(b, "teams")) != 6 || at(b, "teams", 0, "code") == nil {
		t.Errorf("the board: %s", text(at(b, "teams")))
	}
	exec(t, `insert into app.submissions select * from jsonb_populate_record(null::app.submissions, $1::jsonb)`, held)
	if count("true") != "6" {
		t.Error("a team that submitted before marks entry opened did not join a panel")
	}
	exec(t, `delete from app.allotments where round_n = 1`)
	exec(t, `delete from app.panels where round_n = 1 and name = 'B1'`)
	want(t, auto("true"), 200, "")
	if n := count("true"); n != "4" {
		t.Errorf("with a track without a panel %s teams were placed", n)
	}
	want(t, panel("B1", trackB, judgeIDs[3]), 200, "")
	if n := count("true"); n != "6" {
		t.Errorf("a new panel left teams waiting: %s placed", n)
	}
	exec(t, `delete from app.allotments where round_n = 1`)
	want(t, call(chief, "POST", "/api/admin/rounds/1/distribute", `{}`), 200, "")
	board := get(t, chief, "/api/admin/rounds/1/panels")
	if at(board, "panels", 0, "judges", 0, "name") != "Named Only" || at(board, "panels", 0, "judges", 0, "email") != "" || size(at(board, "panels", 0, "judges")) != 3 {
		t.Error("the judges' names were lost:", at(board, "panels", 0, "judges"))
	}
	if n := []int{size(at(board, "panels", 0, "teams")), size(at(board, "panels", 1, "teams")), size(at(board, "panels", 2, "teams")), size(at(board, "unplaced"))}; fmt.Sprint(n) != "[2 2 2 0]" {
		t.Fatalf("shared out as %v", n)
	}
	panelID := func(i int) string { return at(board, "panels", i, "id").(string) }
	teamID := func(p, i int) string { return at(board, "panels", p, "teams", i, "id").(string) }
	move := func(team string, panel, before any) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/rounds/1/move", text(J{"team": team, "panel": panel, "before": before}))
	}
	want(t, move(teamID(1, 0), panelID(0), teamID(0, 1)), 200, "")
	want(t, move(teamID(0, 1), panelID(0), teamID(0, 0)), 200, "")
	if got := value(t, `select string_agg(team_id::text, ' ' order by position) from app.allotments where panel_id = $1`, panelID(0)); got != teamID(0, 1)+" "+teamID(0, 0)+" "+teamID(1, 0) {
		t.Errorf("order after moving: %s", got)
	}

	// ---- judging, with a screen watching over a real connection
	real := httptest.NewServer(site)
	defer real.Close()
	screenCookie, _ := login(t, "display")
	req, _ := http.NewRequest("GET", real.URL+livePath, nil)
	req.AddCookie(screenCookie)
	stream, err := http.DefaultClient.Do(req)
	if err != nil || stream.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatal("no live connection", err)
	}
	defer stream.Body.Close()
	views := make(chan J, 20)
	go func() {
		s := bufio.NewScanner(stream.Body)
		for s.Scan() {
			if d, ok := strings.CutPrefix(s.Text(), "data: "); ok {
				var v J
				json.Unmarshal([]byte(d), &v)
				views <- v
			}
		}
	}()
	await := func(why string, good func(J) bool) {
		t.Helper()
		end := time.After(time.Second)
		for {
			select {
			case v := <-views:
				if strings.Contains(text(v), "SECRET") || strings.Contains(text(v), "marks") || strings.Contains(text(v), "15.5") {
					t.Error("the screen shows marks")
				}
				if good(v) {
					return
				}
			case <-end:
				t.Fatalf("the screen did not show within a second: %s", why)
			}
		}
	}
	await("nothing yet", func(v J) bool { return at(v, "round") == nil })
	if at(get(t, judges[0], "/api/judge"), "round") != nil {
		t.Error("judges see teams before marks open")
	}
	// Opening marks entry places a team that has submitted. One that submits after that joins a panel by itself, once.
	tardy := teamID(2, 1)
	placed := func() string {
		return value(t, `select coalesce((select p.name || ' ' || a.position from app.allotments a join app.panels p on p.id = a.panel_id where a.round_n = 1 and a.team_id = $1), 'none')`, tardy)
	}
	where := placed()
	exec(t, `delete from app.allotments where round_n = 1 and team_id = $1`, tardy)
	want(t, open(true), 200, "")
	if placed() != where {
		t.Errorf("after opening the team is at %s, not %s", placed(), where)
	}
	exec(t, `delete from app.allotments where round_n = 1 and team_id = $1`, tardy)
	exec(t, `delete from app.submissions where round_n = 1 and team_id = $1`, tardy)
	submit := func() {
		for _, s := range squads {
			if s.id == tardy {
				want(t, send(s.lead, 1, 5, `"git":"https://github.com/a/b"`), 200, "")
			}
		}
	}
	submit()
	if placed() != where || size(at(get(t, judges[3], "/api/judge"), "teams")) != 2 {
		t.Errorf("a team that submitted late is at %s, not %s", placed(), where)
	}
	want(t, move(tardy, nil, nil), 200, "") // taken off by an admin: sending again does not put it back
	submit()
	if placed() != "none" {
		t.Error("a team an admin took off came back by itself")
	}
	want(t, move(tardy, panelID(2), nil), 200, "") // and it can still be moved by hand
	first := teamID(0, 1)
	firstName := value(t, `select name from app.teams where id = $1`, first)
	await("the first team", func(v J) bool { return at(v, "panels", 0, "queue", 0) == firstName })
	view := get(t, judges[0], "/api/judge")
	if at(view, "teams", 0, "code") != value(t, `select code from app.teams where id = $1`, first) {
		t.Error("the judge does not see the team code")
	}
	exec(t, `update app.teams set locked_at = null where id = $1`, first)
	exec(t, `update app.rounds set closes_at = now() + interval '1 hour' where n = 0`)
	if at(get(t, judges[0], "/api/judge"), "teams", 0, "code") != nil {
		t.Error("a judge sees a code that still lets people join")
	}
	exec(t, `update app.rounds set closes_at = now() - interval '1 minute' where n = 0`)
	exec(t, `update app.teams set locked_at = now() where id = $1`, first)
	if size(at(view, "teams")) != 3 || at(view, "teams", 0, "id") != first || size(at(view, "criteria")) != 2 {
		t.Fatalf("a judge sees %s", text(view))
	}
	// Judges give marks for what they see in the room. What a team sent, and what was said before, stays with the admins.
	for _, key := range []string{"sent", "links", "idea", "description", "comments", "fields"} {
		if strings.Contains(text(view), `"`+key+`":`) {
			t.Errorf("a judge is sent %s", key)
		}
	}
	// Another panel's judge gets none of this team, and nobody else gets the judging page.
	for _, c := range judges[2:4] {
		if strings.Contains(text(get(t, c, "/api/judge")), first) {
			t.Error("a judge sees a team from another panel")
		}
	}
	for _, c := range []*http.Cookie{lead, screenCookie, nil} {
		if w := call(c, "GET", "/api/judge", ""); w.Code != 401 && w.Code != 403 {
			t.Errorf("someone who is not a judge got %d", w.Code)
		}
	}
	mark := func(c *http.Cookie, team, marks string, save bool) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/judge/score", `{"team":"`+team+`","marks":`+marks+`,"comment":"SECRETNOTE","save":`+fmt.Sprint(save)+`}`)
	}
	want(t, mark(judges[2], first, `{"a":1}`, false), 403, "not_your_team")
	want(t, mark(judges[0], first, `{"a":5}`, false), 200, "")
	want(t, mark(judges[0], first, `{"a":5}`, true), 422, "marks_missing")
	for _, bad := range []string{`{"a":11,"b":1}`, `{"a":-1,"b":1}`, `{"a":1.3,"b":1}`, `{"a":"9","b":1}`, `{"a":1,"b":1,"c":1}`, `[]`} {
		want(t, mark(judges[0], first, bad, true), 422, "bad_marks")
	}
	want(t, mark(judges[0], first, `{"a":5,"b":10.5}`, true), 200, "")
	saved := func() string {
		return value(t, `select (saved_at is not null)::text || ' ' || total from app.scores where team_id = $1 and round_n = 1`, first)
	}
	want(t, mark(judges[0], first, `{"a":9,"b":20}`, false), 200, "") // typed after saving: kept, and still saved
	if saved() != "true 29.00" {
		t.Error("a change after saving:", saved())
	}
	want(t, mark(judges[0], first, `{"a":9}`, false), 200, "") // a cleared mark
	if saved() != "false 9.00" {
		t.Error("a cleared mark:", saved())
	}
	want(t, mark(judges[0], first, `{"a":5,"b":10.5}`, true), 200, "")
	freeze := func(c *http.Cookie) *httptest.ResponseRecorder { return call(c, "PUT", "/api/judge/freeze", `{}`) }
	if w := freeze(judges[0]); w.Code != 422 || !strings.Contains(w.Body.String(), "save_first") || strings.Contains(w.Body.String(), firstName) {
		t.Error("freezing with teams left:", w.Code, w.Body)
	}
	want(t, move(first, panelID(1), nil), 409, "team_marked")
	want(t, call(chief, "PUT", "/api/admin/rounds/1/rubric", `[{"key":"a","name":"Idea","max":10}]`), 409, "rubric_in_use")
	want(t, call(chief, "DELETE", "/api/admin/panels/"+panelID(0), `{}`), 409, "panel_started")
	want(t, mark(judges[1], first, `{"a":10,"b":20}`, true), 200, "")
	await("the next team, after both judges saved", func(v J) bool {
		return at(v, "panels", 0, "last") == firstName && at(v, "panels", 0, "queue", 0) != firstName
	})
	for p, js := range [][]*http.Cookie{{judges[0], judges[1]}, {judges[2]}, {judges[3]}} {
		for _, c := range js {
			for i, tm := range at(get(t, c, "/api/judge"), "teams").([]any) {
				if at(tm, "mine", "saved") != true {
					want(t, mark(c, at(tm, "id").(string), fmt.Sprintf(`{"a":%d,"b":%d}`, i+p, 3+p), true), 200, "")
				}
			}
		}
	}

	// ---- an admin enters and changes marks for a judge until they are frozen
	server.cache.FlushDB(ctx) // this admin has made a minute's worth of changes by now
	enter := func(c *http.Cookie, judge, marks string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/admin/rounds/1/score", `{"team":"`+first+`","judge":"`+judge+`","marks":`+marks+`,"comment":"By admin"}`)
	}
	want(t, enter(judges[0], judgeIDs[0], `{"a":9,"b":9}`), 403, "forbidden")
	want(t, enter(chief, judgeIDs[2], `{"a":9,"b":9}`), 409, "not_on_panel")
	want(t, enter(chief, judgeIDs[0], `{"a":9}`), 422, "marks_missing")
	want(t, enter(chief, judgeIDs[0], `{"a":11,"b":9}`), 422, "bad_marks")
	want(t, enter(chief, judgeIDs[0], `{"a":9,"b":9}`), 200, "")
	if m := at(get(t, judges[0], "/api/judge"), "teams", 0, "mine"); at(m, "marks", "a") != 9.0 || at(m, "saved") != true || at(m, "admin_at") == nil || at(m, "comment") != "By admin" {
		t.Errorf("the judge sees %s", text(m))
	}
	if d := value(t, `select detail::text from app.audit_log where action = 'score.entered' order by id desc limit 1`); !strings.Contains(d, "15.5") || !strings.Contains(d, `"total": 18`) || strings.Contains(d, `"key"`) {
		t.Errorf("the log says %s", d)
	}
	exec(t, `delete from app.scores where round_n = 1 and team_id = $1 and judge_id = $2`, first, judgeIDs[0])
	want(t, enter(chief, judgeIDs[0], `{"a":5,"b":10.5}`), 200, "") // also when the judge has none yet

	// ---- what an admin sees, then freezing a whole round at once
	stage := func(judge int) string {
		return at(get(t, chief, "/api/admin/rounds/1/progress"), "list", 0, "teams", 0, "marks", judgeIDs[judge], "state").(string)
	}
	if stage(0) != "saved" {
		t.Error("the admin sees", stage(0))
	}
	if value(t, `select count(*)::text from app.scores where frozen_at is not null and round_n = 1`) != "0" {
		t.Error("saving froze something")
	}
	// An admin freezes for one judge, then for everyone else, by the same rule.
	server.cache.FlushDB(ctx) // this admin has made a minute's worth of changes by now
	freezeFor := func(c *http.Cookie, judge string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/admin/rounds/1/freeze", `{"judge":`+judge+`}`)
	}
	want(t, freezeFor(judges[0], "null"), 403, "forbidden")
	want(t, freezeFor(chief, `"`+leadID+`"`), 409, "not_on_panel")
	want(t, mark(judges[1], first, `{"a":10}`, false), 200, "") // a cleared mark is not saved
	if w := freezeFor(chief, "null"); w.Code != 422 || !strings.Contains(w.Body.String(), firstName) || value(t, `select count(*)::text from app.scores where frozen_at is not null and round_n = 1`) != "0" {
		t.Error("freezing for all with a team left:", w.Code, w.Body)
	}
	want(t, freezeFor(chief, `"`+judgeIDs[0]+`"`), 200, "")
	if stage(0) != "frozen" || stage(1) == "frozen" {
		t.Error("freezing for one judge:", stage(0), stage(1))
	}
	want(t, mark(judges[1], first, `{"a":10,"b":20}`, true), 200, "")
	want(t, freezeFor(chief, "null"), 200, "")
	if n := value(t, `select count(*)::text from app.scores where frozen_at is null and round_n = 1`); n != "0" {
		t.Errorf("%s marks are not frozen", n)
	}
	exec(t, `update app.scores set frozen_at = null where round_n = 1 and judge_id = $1`, judgeIDs[3]) // and a judge still can
	for _, c := range judges[:4] {
		want(t, freeze(c), 200, "")
	}
	if stage(0) != "frozen" {
		t.Error("after freezing the admin sees", stage(0))
	}
	want(t, mark(judges[0], first, `{"a":9,"b":20}`, true), 409, "frozen")
	want(t, enter(chief, judgeIDs[0], `{"a":9,"b":20}`), 409, "frozen")
	want(t, mark(judges[0], first, `{"a":9,"b":20}`, false), 409, "frozen")

	// ---- the correction password
	server.cache.FlushDB(ctx) // this admin has made a minute's worth of changes by now
	var sent []string
	server.mail = func(to, _, body string) error { sent = append(sent, to+" "+body); return nil }
	correct := func(c *http.Cookie, judge, pw string) *httptest.ResponseRecorder {
		return call(c, "PUT", "/api/score/correct", text(J{"round": 1, "team": first, "judge": judge, "marks": J{"a": 6, "b": 10}, "comment": "", "password": pw}))
	}
	want(t, correct(judges[0], judgeIDs[0], ""), 409, "vault_empty")
	want(t, call(chief, "POST", "/api/admin/password/code", `{"for":"reset"}`), 409, "vault_empty")
	want(t, call(chief, "POST", "/api/admin/password", `{"email":"safe@example.com","password":"short"}`), 422, "weak_password")
	want(t, call(chief, "POST", "/api/admin/password", `{"email":"a@b.com\r\nBcc: x@y.com","password":"long enough 1"}`), 422, "bad_email")
	want(t, call(chief, "POST", "/api/admin/password", `{"email":"safe@example.com","password":"long enough 1"}`), 200, "")
	if h := value(t, `select password_hash from app.vault`); !strings.HasPrefix(h, "$2a$10$") || len(h) != 60 {
		t.Error("the password is not stored as a bcrypt hash")
	}
	if value(t, `select has_table_privilege('yantra_api', 'app.vault', 'select')::text`) != "false" {
		t.Error("the site account can read the password hash")
	}
	want(t, call(chief, "POST", "/api/admin/password", `{"email":"thief@example.com","password":"long enough 2"}`), 409, "vault_set")
	if s := call(chief, "GET", "/api/admin/password", "").Body.String(); strings.Contains(s, "safe@") || !strings.Contains(s, "s***@example.com") {
		t.Errorf("the password page says %s", s)
	}
	want(t, correct(judges[0], judgeIDs[0], "wrong"), 403, "wrong_password")
	want(t, correct(judges[0], judgeIDs[1], "long enough 1"), 403, "forbidden") // another judge's marks
	want(t, correct(judges[0], judgeIDs[0], "long enough 1"), 200, "")
	if s := value(t, `select earlier::text || total::text from app.scores where team_id = $1 and judge_id = $2`, first, judgeIDs[0]); !strings.Contains(s, "15.5") || !strings.HasSuffix(s, "16.00") {
		t.Errorf("the marks before were not kept: %s", s)
	}
	sendCode := func(what string) string {
		w := call(chief, "POST", "/api/admin/password/code", `{"for":"`+what+`"}`)
		want(t, w, 200, "")
		last := sent[len(sent)-1]
		c := last[strings.Index(last, "Code: ")+6:][:8]
		if strings.Contains(w.Body.String(), c) || !strings.HasPrefix(last, "safe@example.com ") {
			t.Error("the code leaked or went astray")
		}
		return c
	}

	server.cache.FlushDB(ctx) // the tries above are counted; start afresh
	reset := func(c, pw string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/password", text(J{"code": c, "password": pw}))
	}
	c := sendCode("reset")
	for range 5 {
		want(t, reset("00000000", "a new password"), 403, "wrong_code")
	}
	want(t, reset(c, "a new password"), 403, "code_expired") // five wrong tries use it up
	c = sendCode("delete")
	want(t, reset(c, "a new password"), 403, "code_expired") // a code for one thing does not do the other
	c = sendCode("reset")
	want(t, reset(c, "a new password"), 200, "")
	want(t, reset(c, "a new password"), 403, "code_expired")
	server.cache.FlushDB(ctx)
	limited := false
	for range 25 {
		limited = limited || code(correct(judges[1], judgeIDs[1], "guess")) == "too_many_tries"
	}
	if !limited {
		t.Error("the password can be guessed without limit")
	}

	// ---- judges together run out of tries, which leaves admins theirs, and right passwords are never counted
	server.cache.FlushDB(ctx)
	for _, i := range []int{0, 1, 2, 3} {
		theirs := value(t, `select team_id::text from app.scores where round_n = 1 and judge_id = $1 and frozen_at is not null limit 1`, judgeIDs[i])
		for range 10 {
			want(t, call(judges[i], "PUT", "/api/score/correct", text(J{"round": 1, "team": theirs, "judge": judgeIDs[i], "marks": J{"a": 6, "b": 10}, "comment": "", "password": "guess"})), 403, "wrong_password")
		}
	}
	server.cache.Del(ctx, server.cache.Keys(ctx, "limit:guess:"+judgeIDs[0]+":*").Val()...)
	want(t, correct(judges[0], judgeIDs[0], "a new password"), 429, "too_many_tries") // the shared one
	want(t, correct(chief, judgeIDs[0], "wrong"), 403, "wrong_password")
	for range 14 {
		want(t, correct(chief, judgeIDs[0], "a new password"), 200, "")
	}
	for range 9 {
		want(t, correct(chief, judgeIDs[0], "wrong"), 403, "wrong_password")
	}
	want(t, correct(chief, judgeIDs[0], "a new password"), 429, "too_many_tries") // ten wrong ones, however many right
	server.cache.FlushDB(ctx)
	var through atomic.Int32
	var all sync.WaitGroup
	for range 40 {
		all.Go(func() {
			if code(correct(judges[1], judgeIDs[1], "guess")) == "wrong_password" {
				through.Add(1)
			}
		})
	}
	all.Wait()
	if n := through.Load(); n > 10 {
		t.Errorf("%d guesses sent at once were all tried", n)
	}
	server.cache.FlushDB(ctx)

	// ---- an extra round can be removed, but not one that teams have worked in
	removing := func(n int, body string) *httptest.ResponseRecorder {
		return call(chief, "DELETE", fmt.Sprintf("/api/admin/rounds/%d", n), body)
	}
	remove := func(n int) *httptest.ResponseRecorder { return removing(n, `{"password":"a new password"}`) }
	before := value(t, `select string_agg(team_id::text || state, ' ' order by team_id, round_n) from app.entries`)
	want(t, call(chief, "POST", "/api/admin/rounds", `{"name":"Round 2"}`), 200, "")
	want(t, call(chief, "POST", "/api/admin/rounds/2/panels", text(J{"name": "X", "room": "", "track_id": trackA, "judges": []J{}})), 200, "")
	want(t, remove(1), 409, "round_not_last")
	want(t, remove(0), 409, "round_not_last")
	exec(t, `insert into app.entries (team_id, round_n) values ($1, 2) on conflict do nothing`, squads[0].id)
	exec(t, `insert into app.submissions (team_id, round_n, by_id) values ($1, 2, $2)`, squads[0].id, leadID)
	want(t, remove(2), 409, "round_in_use")
	exec(t, `delete from app.submissions where round_n = 2`)
	want(t, removing(2, `{}`), 403, "wrong_password")
	want(t, removing(2, `{"password":"wrong"}`), 403, "wrong_password")
	want(t, removing(2, `{"code":"`+sendCode("delete")+`"}`), 403, "code_expired") // a code to delete a team
	byCode := sendCode("round")
	want(t, removing(2, `{"code":"00000000"}`), 403, "wrong_code")
	if value(t, `select count(*)::text from app.rounds where n = 2`) != "1" {
		t.Fatal("the round went without the password or a code")
	}
	want(t, removing(2, `{"code":"`+byCode+`"}`), 200, "")
	server.cache.FlushDB(ctx)
	want(t, call(chief, "POST", "/api/admin/rounds", `{"name":"Round 2"}`), 200, "")
	want(t, removing(2, `{"code":"`+byCode+`"}`), 403, "code_expired") // it works once
	want(t, remove(2), 200, "")
	want(t, remove(2), 404, "not_found")
	if now := value(t, `select string_agg(team_id::text || state, ' ' order by team_id, round_n) from app.entries`); now != before {
		t.Error("removing a round changed the earlier ones")
	}
	if code := remove(1).Code; code != 409 {
		t.Errorf("a round with marks was removed: %d", code)
	}

	// ---- closing, results and winners
	want(t, qualify(1, true, squads[0]), 409, "close_marks_first")
	want(t, open(false), 200, "")
	want(t, mark(judges[0], first, `{"a":1,"b":1}`, false), 409, "marks_closed")
	want(t, correct(judges[0], judgeIDs[0], "a new password"), 409, "marks_closed")
	want(t, correct(chief, judgeIDs[0], "a new password"), 200, "") // an admin still can, with the password
	exec(t, `insert into app.scores (round_n, team_id, judge_id, marks, total, frozen_at) values (0, $1, $2, '{}', 60, now())`, first, judgeIDs[0])
	list := get(t, chief, "/api/admin/rounds/1/teams")
	found := false
	for _, x := range at(list, "list").([]any) {
		if at(x, "id") == first {
			found = at(x, "average") == 23.0 && at(x, "marked") == 2.0 && size(at(x, "scores")) == 2 && at(x, "scores", 0, "average") == 60.0 && at(x, "scores", 0, "max") == 100.0 && at(x, "scores", 1, "max") == 30.0 && at(x, "overall") == 68.33 // 60, and 23 of 30
		}
	}
	if !found {
		t.Errorf("averages: %s", text(list))
	}
	exec(t, `delete from app.scores where round_n = 0`)
	schedule(t, 1, "-2 hour", "-1 second")
	want(t, qualify(1, true, squads[0], squads[1], squads[2]), 200, "")
	want(t, call(chief, "POST", "/api/admin/rounds/1/publish", `{}`), 200, "")
	for _, s := range []squad{squads[0], squads[5]} {
		if v := text(get(t, s.lead, "/api/team")); strings.Contains(v, "SECRET") || strings.Contains(v, "total") || strings.Contains(v, "criteria") {
			t.Errorf("a participant sees marks: %s", v)
		}
	}
	winners := func(list ...J) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/winners", text(list))
	}
	want(t, winners(J{"track": nil, "rank": 1, "title": "Winner", "team": squads[5].id}), 422, "not_finalist") // marked in the last round, but not qualified
	if x := at(get(t, chief, "/api/admin/winners"), "teams", 0); size(at(x, "scores")) != 2 || at(x, "scores", 0, "average") != nil || at(x, "scores", 1, "average") == nil || at(x, "overall") == nil {
		t.Errorf("a finalist: %s", text(x))
	}
	if n := size(at(get(t, chief, "/api/admin/winners"), "teams")); n != 3 {
		t.Errorf("%d teams can be picked as winners, want the 3 that qualified in the last round", n)
	}
	want(t, winners(J{"track": trackB, "rank": 1, "title": "Winner", "team": squads[0].id}), 422, "bad_winner")
	want(t, winners(J{"track": nil, "rank": 1, "title": "Winner", "team": squads[0].id}, J{"track": nil, "rank": 2, "title": "Second", "team": squads[0].id}), 409, "winner_twice")
	want(t, call(chief, "PUT", "/api/admin/winners/released", `{"released":true}`), 409, "no_winners")
	want(t, winners(J{"track": nil, "rank": 1, "title": "Winner", "team": squads[0].id}, J{"track": trackB, "rank": 1, "title": "Track winner", "team": squads[2].id}), 200, "")
	if strings.Contains(call(nil, "GET", "/api/content", "").Body.String(), "Track winner") {
		t.Error("winners show before release")
	}
	want(t, call(chief, "PUT", "/api/admin/winners/released", `{"released":true}`), 200, "")
	if !strings.Contains(call(nil, "GET", "/api/content", "").Body.String(), "Track winner") {
		t.Error("winners do not show after release")
	}
	want(t, winners(), 409, "winners_released")

	// ---- certificates
	certs := func(c *http.Cookie) []any { return at(get(t, c, "/api/me/certificates"), "list").([]any) }
	if len(certs(lead)) != 0 {
		t.Error("certificates show before release")
	}
	want(t, call(lead, "GET", "/api/me/certificates/participation", ""), 404, "not_found")
	for _, k := range []string{"participation", "winner"} {
		want(t, call(chief, "PUT", "/api/admin/certificates/"+k+"/released", `{"released":true}`), 200, "")
	}
	if a, b, c := len(certs(lead)), len(certs(squads[4].lead)), len(certs(theta.lead)); a != 2 || b != 1 || c != 0 {
		t.Errorf("certificates: %d %d %d", a, b, c)
	}
	for _, x := range certs(lead) {
		w := call(lead, "GET", "/api/me/certificates/"+at(x, "id").(string), "")
		if w.Code != 200 || !bytes.HasPrefix(w.Body.Bytes(), []byte("%PDF-")) {
			t.Errorf("certificate: %d", w.Code)
		}
	}
	for _, k := range []string{"participation", "winner"} {
		base := "/api/admin/certificates/" + k
		people := at(get(t, chief, base+"/people"), "list").([]any)
		if len(people) == 0 || k == "winner" && len(people) < size(at(get(t, chief, "/api/admin/winners"), "winners")) {
			t.Errorf("%s: %d people", k, len(people))
			continue
		}
		merged := call(chief, "GET", base+"/download/merged?part=1", "")
		if n := bytes.Count(merged.Body.Bytes(), []byte("/Type /Page\n")); merged.Code != 200 || n != len(people) {
			t.Errorf("%s merged: status %d, %d pages for %d people", k, merged.Code, n, len(people))
		}
		w := call(chief, "GET", base+"/download/zip?part=1", "")
		z, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
		if err != nil || len(z.File) != len(people) {
			t.Fatalf("%s zip: status %d, %v", k, w.Code, err)
		}
		names := map[string]bool{}
		for _, f := range z.File {
			r, _ := f.Open()
			b, err := io.ReadAll(r)
			if err != nil || !bytes.HasPrefix(b, []byte("%PDF-")) || names[f.Name] || strings.ContainsAny(f.Name, `/\:=`) || strings.Contains(f.Name, "..") {
				t.Errorf("%s zip holds a bad file: %q", k, f.Name)
			}
			names[f.Name] = true
		}
		one := call(chief, "GET", base+"/people/"+at(people[0], "id").(string), "")
		if one.Code != 200 || !bytes.HasPrefix(one.Body.Bytes(), []byte("%PDF-")) {
			t.Errorf("%s one: %d", k, one.Code)
		}
		want(t, call(chief, "GET", base+"/people/nobody", ""), 404, "not_found")
		want(t, call(chief, "GET", base+"/download/zip?part=2", ""), 404, "not_found")
		want(t, call(chief, "GET", base+"/download/other?part=1", ""), 404, "not_found")
		want(t, call(lead, "GET", base+"/people", ""), 403, "forbidden")
		want(t, call(judges[0], "GET", base+"/download/zip?part=1", ""), 403, "forbidden")
	}
	want(t, call(chief, "GET", "/api/admin/certificates/other/people", ""), 404, "not_found")
	want(t, call(squads[4].lead, "GET", "/api/me/certificates/"+at(certs(lead)[1], "id").(string), ""), 404, "not_found")
	var pic bytes.Buffer
	png.Encode(&pic, image.NewRGBA(image.Rect(0, 0, 900, 600)))
	w = file(chief, "bg.png", pic.Bytes())
	want(t, w, 200, "")
	json.Unmarshal(w.Body.Bytes(), &added)
	fields := J{"field": "name", "text": "", "x": 50, "y": 50, "w": 20, "size": 9, "font": "greatvibes", "bold": true, "italic": true, "underline": true, "color": "#aa0000", "align": "right"}
	want(t, call(chief, "PUT", "/api/admin/certificates/winner", text(J{"background_id": added.ID, "fields": []J{fields}})), 200, "")
	want(t, call(chief, "GET", "/api/admin/certificates/winner/sample", ""), 200, "")
	fields["font"] = "../../etc/passwd"
	want(t, call(chief, "PUT", "/api/admin/certificates/winner", text(J{"background_id": nil, "fields": []J{fields}})), 422, "bad_design")
	want(t, call(chief, "GET", "/api/admin/fonts/..%2fart%2fwinner", ""), 404, "not_found")

	// ---- Excel
	book := func(path string) *excelize.File {
		w := call(chief, "GET", "/api/admin/export/"+path, "")
		want(t, w, 200, "")
		f, err := excelize.OpenReader(w.Body)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	f := book("all")
	if n := len(f.GetSheetList()); n != 12 {
		t.Errorf("%d sheets: %v", n, f.GetSheetList())
	}
	for _, sheet := range f.GetSheetList() {
		rows, _ := f.GetRows(sheet)
		if len(rows) < 2 && sheet != "Round 0 scores" { // nobody marked Round 0
			t.Errorf("%s is empty", sheet)
		}
		for r := range rows {
			for c := range rows[r] {
				cell, _ := excelize.CoordinatesToCellName(c+1, r+1)
				if formula, _ := f.GetCellFormula(sheet, cell); formula != "" {
					t.Errorf("a formula in %s %s: %s", sheet, cell, formula)
				}
			}
		}
	}
	rows, _ := f.GetRows("Round 1 teams")
	if len(rows) != 7 || rows[0][7] != "Template check" || rows[0][9] != "Code" || rows[1][9] != "View" {
		t.Errorf("round 1 sheet: %v", rows)
	}
	if ok, to, _ := f.GetCellHyperLink("Round 1 teams", "J2"); !ok || to != "https://github.com/a/b" {
		t.Errorf("no link behind View: %s", to)
	}
	rows, _ = book("qualifiers?round=1").GetRows("Round 1 qualifiers")
	if len(rows) != 4 || len(rows[0]) != 4 || rows[1][3] != "9876543210" {
		t.Errorf("qualifiers: %v", rows)
	}
	want(t, call(chief, "GET", "/api/admin/export/scores?round=7", ""), 404, "not_found")
	rows, _ = book("hardware").GetRows("Hardware")
	if len(rows) != 3 || rows[1][0] != "ALPHA ONE" || rows[1][3] != "ARDUINO UNO" || rows[1][4] != "2" || rows[1][7] != "9876543210" || rows[2][3] != "=SUM(1)" {
		t.Errorf("hardware sheet: %v", rows)
	}
	for _, x := range [][2]string{{"registrations", "Registrations"}, {"winners", "Winners"}, {"qualifiers?round=0", "Round 0 qualifiers"}, {"hardware", "Hardware"}} {
		rows, _ = book(x[0]).GetRows(x[1])
		if i := slices.Index(rows[0], "Email"); i < 0 || rows[0][i+1] != "Phone" {
			t.Errorf("%s has no phone beside the email: %v", x[1], rows[0])
		}
	}

	// ---- deleting and restoring
	server.cache.FlushDB(ctx)
	del := func(s squad, body string) *httptest.ResponseRecorder {
		return call(chief, "POST", "/api/admin/teams/"+s.id+"/delete", body)
	}
	want(t, del(squads[0], `{"password":"a new password"}`), 409, "team_won")
	want(t, del(theta, `{}`), 403, "wrong_password")
	want(t, del(theta, `{"code":"`+sendCode("delete")+`"}`), 200, "")
	if at(get(t, theta.lead, "/api/team"), "team") != nil {
		t.Error("a deleted team still shows")
	}
	want(t, call(chief, "POST", "/api/admin/teams/"+theta.id+"/restore", `{}`), 200, "")
	if size(at(get(t, theta.lead, "/api/team"), "team", "members")) != 2 {
		t.Error("the team did not come back whole")
	}
	want(t, del(theta, `{"password":"a new password"}`), 200, "")

	// ---- a change made straight in the database shows up
	check := func() string { return text(at(get(t, chief, "/api/admin/records/check"), "problems")) }
	if p := check(); p != "[]" {
		t.Fatalf("good records fail the check: %s", p)
	}
	for _, x := range [][2]string{
		{`update app.scores set marks = '{"a":10,"b":20}', total = 30 where team_id = '` + squads[1].id + `'`, `update app.scores s set marks = l.detail->'marks', total = (l.detail->>'total')::numeric from app.audit_log l where s.team_id = '` + squads[1].id + `' and l.detail->>'key' = app.score_key(s.round_n, s.team_id, s.judge_id)`},
		{`update app.entries set state = 'qualified' where team_id = '` + squads[5].id + `' and round_n = 1`, `update app.entries set state = 'not_qualified' where team_id = '` + squads[5].id + `' and round_n = 1`},
		{`update app.winners set title = 'Changed' where rank = 1 and track_id is null`, `update app.winners set title = 'Winner' where rank = 1 and track_id is null`},
	} {
		exec(t, x[0])
		if check() == "[]" {
			t.Errorf("not noticed: %s", x[0])
		}
		exec(t, x[1])
		if p := check(); p != "[]" {
			t.Fatalf("still wrong after undoing: %s", p)
		}
	}
	var log struct{ OK bool }
	json.Unmarshal(call(chief, "GET", "/api/admin/log/check", "").Body.Bytes(), &log)
	if !log.OK {
		t.Error("the log is broken")
	}
	if s := value(t, `select string_agg(detail::text, '') from app.audit_log`); strings.Contains(s, "password") && strings.Contains(s, "a new password") {
		t.Error("the password is in the log")
	}
	if len(value(t, `select string_agg(password_hash, '') from app.vault`)) != 60 {
		t.Error("the password is not stored as a hash")
	}
}

func TestMailSettings(t *testing.T) {
	if m, err := newMailer(""); m != nil || err != nil {
		t.Error("no address should mean no email")
	}
	for _, bad := range []string{"http://x:1?from=a@b.com", "smtp://host?from=a@b.com", "smtp://u:p@host:587", "smtp://u:hidden-value@host:587?from=x"} {
		if _, err := newMailer(bad); err == nil || strings.Contains(err.Error(), "hidden-value") {
			t.Errorf("%s: %v", bad, err)
		}
	}
}

func file(c *http.Cookie, name string, b []byte) *httptest.ResponseRecorder {
	return call(c, "POST", "/api/admin/files?name="+name, string(b), func(r *http.Request) { r.Header.Set("Content-Type", "application/octet-stream") })
}

func TestRoundNote(t *testing.T) {
	chief, _ := login(t, "admin")
	exec(t, `update app.rounds set published_at = null where n = 0`)
	defer exec(t, `update app.rounds set note = null where n = 0`)
	put := func(note string) *httptest.ResponseRecorder {
		return call(chief, "PUT", "/api/admin/rounds/0/note", `{"note":`+note+`}`)
	}
	for _, bad := range []string{`"x"`, `[]`, `[1]`, `[{}]`, `[{"s":"x"}]`, `[{"s":[1]}]`, `[{"s":[{"t":1}]}]`, `[{"s":[{"t":"x","z":"huge"}]}]`, `[{"s":[]}]`, `[{"s":[{"t":"` + strings.Repeat("a", 5001) + `"}]}]`} {
		want(t, put(bad), 422, "bad_note")
	}
	want(t, put(`[{"s":[{"t":"Read this","b":true,"u":true,"z":"x"}]},{"li":true,"s":[{"t":"<script>one</script>"}]}]`), 200, "")
	if s := text(get(t, chief, "/api/admin/rounds")); !strings.Contains(s, "Read this") {
		t.Error("the note is not in the list of rounds")
	}
	want(t, put(`null`), 200, "")
	if value(t, `select (note is null)::text from app.rounds where n = 0`) != "true" {
		t.Error("the note was not removed")
	}
	exec(t, `update app.rounds set published_at = now() where n = 0`)
	want(t, put(`null`), 409, "already_published")
	exec(t, `update app.rounds set published_at = null where n = 0`)
}

func TestAdminMakesATeam(t *testing.T) {
	openRegistration(t)
	exec(t, `update app.event set registration_closes_at = now() - interval '1 minute'`) // an admin is not held to it
	exec(t, `update app.rounds set published_at = null where n = 0`)
	defer exec(t, `update app.teams set deleted_at = now() where name like 'MADE %'`)
	defer exec(t, `delete from app.members where team_id in (select id from app.teams where name like 'MADE %')`)
	chief, _ := login(t, "admin")
	want(t, call(chief, "POST", "/api/admin/content/tracks", `{"name":"Made","summary":"","published":true}`), 200, "")
	want(t, call(chief, "POST", "/api/admin/content/statements", `{"track_id":"`+value(t, `select id::text from app.tracks where name = 'Made'`)+`","title":"Made","body":"x","published":true}`), 200, "")
	st := value(t, `select id::text from app.statements where title = 'Made'`)
	old, oldID := entrant2(t, "woman")
	oldMail := value(t, `select email from app.users where id = $1`, oldID)
	fresh, reg := fmt.Sprintf("fresh%d@vitstudent.ac.in", next()), fmt.Sprintf("24MDE%04d", next())
	make := func(name string, members ...J) *httptest.ResponseRecorder {
		return call(chief, "POST", "/api/admin/teams", text(J{"name": name, "statement_id": st, "members": members}))
	}
	a, b := J{"email": oldMail, "reg_no": "24ZZZ9999", "gender": "man"}, J{"email": strings.ToUpper(fresh), "name": "Fresh", "reg_no": reg, "gender": "man", "phone": "+91 90000 00002"}
	want(t, make("MADE ONE", []J{}...), 422, "member_count")
	want(t, make("MADE ONE", a, a, a, a, a, a), 422, "member_count")
	want(t, make("x", a), 422, "bad_team_name")
	want(t, make("MADE ONE", J{"email": "a@gmail.com"}), 422, "member_email")
	want(t, make("MADE ONE", a, a), 422, "member_twice")
	w := make("MADE ONE", a, J{"email": fresh})
	if want(t, w, 422, "member_details"); !strings.Contains(w.Body.String(), fresh) {
		t.Error("it does not say who is missing details:", w.Body)
	}
	want(t, make("MADE ONE", a, J{"email": fresh, "gender": "man", "phone": "9000000003", "reg_no": value(t, `select reg_no from app.users where id = $1`, oldID)}), 409, "member_reg_no")
	if value(t, `select count(*)::text from app.users where email = $1`, fresh) != "0" {
		t.Error("a refused team left an account behind")
	}
	staff := fmt.Sprintf("helper%d@vitstudent.ac.in", next())
	exec(t, `insert into app.users (email, role) values ($1, 'judge')`, staff)
	want(t, make("MADE ONE", J{"email": staff}), 409, "member_staff")
	want(t, make("made  one", a, b), 200, "")
	want(t, make("MADE ONE", J{"email": staff}), 409, "team_name_taken")
	want(t, make("MADE TWO", a), 409, "member_has_team")
	team := get(t, old, "/api/team")
	if at(team, "team", "name") != "MADE ONE" || at(team, "team", "lead") != true || len(at(team, "team", "members").([]any)) != 2 || at(team, "team", "members", 1, "name") != "FRESH" || at(team, "team", "rounds", 0, "n") != 0.0 {
		t.Error("the team is wrong:", text(team))
	}
	if strings.Contains(text(team), "24ZZZ9999") {
		t.Error("it replaced what the student had entered")
	}
	mate, _ := enter(t, fresh)
	if at(get(t, mate, "/api/team"), "team", "lead") != false {
		t.Error("the new student is not in the team")
	}
	exec(t, `update app.rounds set published_at = now() where n = 0`)
	defer exec(t, `update app.rounds set published_at = null where n = 0`)
	want(t, make("MADE THREE", J{"email": "z" + fresh, "reg_no": "24MDZ0001", "gender": "man", "phone": "9000000004"}), 409, "teams_final")
}
