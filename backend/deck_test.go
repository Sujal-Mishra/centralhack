package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// deckOf makes a small .pptx. Each slide is a title and its text.
func deckOf(slides ...[2]string) []byte {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	z.Create("ppt/presentation.xml")
	for i, s := range slides {
		w, _ := z.Create(fmt.Sprintf("ppt/slides/slide%d.xml", i+1))
		fmt.Fprintf(w, `<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>%s</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>%s</a:t></a:r></a:p><a:p><a:fld><a:t>%d</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`, s[0], s[1], i)
	}
	z.Close()
	return b.Bytes()
}

func TestTemplateCheck(t *testing.T) {
	openRegistration(t)
	defer exec(t, `update app.rounds set opens_at = null, closes_at = null, template_id = null where n = 0`)
	defer exec(t, `delete from app.submissions`)
	defer exec(t, `update app.teams set deleted_at = now() where name = 'DECK HANDS'`)
	chief, _ := login(t, "admin")
	lead, _ := entrant2(t, "woman")
	mate, _ := entrant2(t, "man")
	other, _ := entrant2(t, "man")
	want(t, call(chief, "POST", "/api/admin/content/tracks", `{"name":"Decks","summary":"","published":true}`), 200, "")
	track := value(t, `select id::text from app.tracks where name = 'Decks'`)
	want(t, call(chief, "POST", "/api/admin/content/statements", `{"track_id":"`+track+`","code":"DK-1","title":"Deck","body":"x","published":true}`), 200, "")
	want(t, call(lead, "POST", "/api/team", `{"name":"DECK HANDS","statement_id":"`+value(t, `select id::text from app.statements where code = 'DK-1'`)+`"}`), 200, "")
	want(t, call(mate, "POST", "/api/team/join", `{"code":"`+at(get(t, lead, "/api/team"), "team", "code").(string)+`"}`), 200, "")

	template := deckOf([2]string{"Team name", "Write your team name"}, [2]string{"1. Problem Statement", "Describe the problem"}, [2]string{"2. Our Solution", "Describe the solution"})
	add := func(name string, b []byte) string {
		w := file(chief, name, b)
		want(t, w, 200, "")
		var x struct{ ID string }
		json.Unmarshal(w.Body.Bytes(), &x)
		return x.ID
	}
	id, pdf := add("t.pptx", template), add("t.pdf", []byte("%PDF-1.7"))
	w := call(chief, "GET", "/api/admin/files/"+id+"/headings", "")
	if want(t, w, 200, ""); !strings.Contains(w.Body.String(), `"1. Problem Statement"`) || !strings.Contains(w.Body.String(), `"slides":3`) {
		t.Error("headings:", w.Body)
	}
	want(t, call(chief, "GET", "/api/admin/files/"+pdf+"/headings", ""), 422, "template_kind")
	schedule(t, 0, "-1 hour", "1 hour")
	exec(t, `update app.rounds set published_at = null where n = 0`)
	put := func(p J) { t.Helper(); want(t, call(chief, "PUT", "/api/admin/rounds/0/check", text(p)), 200, "") }
	want(t, call(lead, "POST", "/api/team/rounds/0/check", `{"link":"https://docs.google.com/presentation/d/abcdefghijk/edit"}`), 404, "not_found") // off
	put(J{"on": true, "template_id": id, "headings": []string{"1. Problem Statement", "2. Our Solution"}})                                          // no limit
	defer put(J{"on": false})
	want(t, call(chief, "PUT", "/api/admin/rounds/0/check", text(J{"on": true, "template_id": id, "headings": []string{" . "}, "most": 4})), 422, "bad_content")

	var asked []string
	decks := map[string]func() (*http.Response, error){}
	gives := func(code int, b []byte) func() (*http.Response, error) {
		return func() (*http.Response, error) {
			return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(b))}, nil
		}
	}
	before := server.web
	defer func() { server.web = before }()
	server.web = fakeWeb(func(r *http.Request) (*http.Response, error) {
		asked = append(asked, r.URL.String())
		for k, f := range decks {
			if strings.Contains(r.URL.String(), k) {
				return f()
			}
		}
		return nil, fmt.Errorf("down")
	})
	good := [][2]string{{"Team", "Deck Hands"}, {"Problem statement", "Queues are long"}, {"Our solution", "Shorter ones"}}
	decks["good-deck-1"] = gives(200, deckOf(good...))
	decks["untouched-1"] = gives(200, template)
	decks["missing-one"] = gives(200, deckOf(good[0], [2]string{"Problem Statement", "our solution comes later"}, [2]string{"Thanks", strings.Repeat("long text ", 20) + "our solution"}))
	decks["too-many-111"] = gives(200, deckOf(append(good, [2]string{"a", "b"}, [2]string{"c", "d"})...))
	many := append([][2]string{}, good...)
	for range 60 {
		many = append(many, [2]string{"More", "about it"})
	}
	decks["many-slides-1"] = gives(200, deckOf(many...))
	decks["not-a-deck-1"] = gives(200, []byte("<html>"))
	decks["private-deck"] = gives(403, nil)
	decks["very-large-1"] = gives(200, make([]byte, maxDeck+1))
	decks["elsewhere-11"] = func() (*http.Response, error) {
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"http://169.254.169.254/latest"}}, Body: http.NoBody}, nil
	}
	link := func(id string) string {
		return `{"link":"https://docs.google.com/presentation/d/` + id + `/edit?usp=sharing"}`
	}
	try := func(id string, parts ...string) {
		t.Helper()
		w := call(lead, "POST", "/api/team/rounds/0/check", link(id))
		want(t, w, 200, "")
		for _, p := range parts {
			if !strings.Contains(w.Body.String(), p) {
				t.Errorf("%s: %s without %s", id, w.Body, p)
			}
		}
	}
	try("good-deck-1", `"problems":[]`, `"read":true`)
	try("untouched-1", `1. Problem Statement\" has not been filled in`, `2. Our Solution\" has not been filled in`)
	try("many-slides-1", `"problems":[]`, `"read":true`)
	put(J{"on": true, "template_id": id, "headings": []string{"1. Problem Statement", "2. Our Solution"}, "most": 4})
	try("missing-one", `2. Our Solution\" is missing`)
	try("too-many-111", "There are 5 slides")
	try("google-is-down", `"read":false`)
	try("elsewhere-11", `"read":false`)
	for id, code := range map[string]string{"not-a-deck-1": "deck_kind", "private-deck": "link_private", "very-large-1": "deck_large"} {
		want(t, call(lead, "POST", "/api/team/rounds/0/check", link(id)), 422, code)
	}
	for _, bad := range []string{"https://drive.google.com/drive/folders/abcdefghijkl", "https://docs.google.com/spreadsheets/d/abcdefghijkl/edit", "https://evil.com/presentation/d/abcdefghijkl", "http://docs.google.com/presentation/d/abcdefghijkl", "https://docs.google.com/presentation/d/../../x"} {
		want(t, call(lead, "POST", "/api/team/rounds/0/check", text(J{"link": bad})), 422, "deck_link")
	}
	want(t, call(other, "POST", "/api/team/rounds/0/check", link("good-deck-1")), 404, "not_found") // not in a team
	for _, a := range asked {
		if !strings.HasPrefix(a, "https://docs.google.com/") {
			t.Error("asked", a)
		}
	}

	submit := func(link string) string {
		w := call(lead, "PUT", "/api/team/rounds/0", `{"description":"`+words(250)+`","links":{"ppt":"`+link+`"}}`)
		return fmt.Sprint(w.Code, w.Body)
	}
	if s := submit("https://docs.google.com/presentation/d/untouched-1/edit"); !strings.HasPrefix(s, "422") || !strings.Contains(s, "deck_wrong") || !strings.Contains(s, "has not been filled in") {
		t.Error("an empty template was accepted:", s)
	}
	state := `select deck from app.submissions b join app.teams x on x.id = b.team_id where x.name = 'DECK HANDS'`
	if s := submit("https://drive.google.com/file/d/good-deck-1/view?usp=sharing"); !strings.HasPrefix(s, "200") || value(t, state) != "followed" {
		t.Error("a good deck was refused:", s)
	}
	// ---- not accepted until it is found to match
	team := `(select id from app.teams where name = 'DECK HANDS')`
	kept := func() string {
		return value(t, `select coalesce((select links->>'ppt' from app.submissions where team_id = `+team+`), 'none')`)
	}
	standing := func() string {
		return value(t, `select coalesce((select coalesce(problems::text, 'waiting') from app.waiting where team_id = `+team+`), 'none')`)
	}
	locked := func() string { return value(t, `select (locked_at is not null)::text from app.teams where id = `+team) }
	again := func(c *http.Cookie, path string) {
		t.Helper()
		exec(t, `update app.waiting set tried_at = now() - interval '1 minute'`)
		want(t, call(c, "POST", path, `{}`), 200, "")
	}
	if standing() != "none" {
		t.Error("an accepted presentation is still held:", standing())
	}
	accepted := kept()
	if s := submit("https://docs.google.com/presentation/d/google-is-down/edit"); !strings.HasPrefix(s, "200") || !strings.Contains(s, "waiting") || standing() != "waiting" || kept() != accepted {
		t.Error("what cannot be checked must wait, and leave what was accepted:", s, standing(), kept())
	}
	if s := text(get(t, mate, "/api/team")); !strings.Contains(s, `"problems":null`) {
		t.Error("the team is not told it is waiting:", s)
	}
	if s := text(call(chief, "GET", "/api/admin/rounds", "").Body.String()); !strings.Contains(s, `\"waiting\": 1`) {
		t.Error("admins do not see it waiting:", s)
	}
	want(t, call(lead, "POST", "/api/team/rounds/0/recheck", `{}`), 200, "") // too soon, so nothing is asked
	want(t, call(mate, "POST", "/api/team/rounds/0/recheck", `{}`), 403, "lead_only")
	again(lead, "/api/team/rounds/0/recheck")
	if standing() != "waiting" {
		t.Error("still down, but it is", standing())
	}
	// The deadline passes while it waits. The team is not late, and the round cannot be published yet.
	exec(t, `delete from app.submissions where team_id = `+team)
	schedule(t, 0, "-2 hour", "-1 second")
	exec(t, `update app.rounds set disqualify_late = true where n = 0`)
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 409, "decks_waiting")
	if value(t, `select state from app.entries where round_n = 0 and team_id = `+team) != "active" || locked() != "true" {
		t.Error("a team was out for a check that had not been made")
	}
	sentAt := value(t, `select at::text from app.waiting where team_id = `+team)
	decks["google-is-down"] = gives(200, deckOf(good...))
	again(chief, "/api/admin/rounds/0/recheck")
	if standing() != "none" || value(t, state) != "followed" || value(t, `select at::text from app.submissions where team_id = `+team) != sentAt {
		t.Error("once it matched it was not accepted with the time it was sent:", standing())
	}
	// Found not to match: never accepted, and the team is told why and can change its members again.
	schedule(t, 0, "-1 hour", "1 hour")
	delete(decks, "google-is-down")
	exec(t, `delete from app.submissions where team_id = `+team)
	submit("https://docs.google.com/presentation/d/google-is-down/edit")
	decks["google-is-down"] = gives(200, deckOf(good[0], good[1]))
	again(lead, "/api/team/rounds/0/recheck")
	if !strings.Contains(standing(), "is missing") || kept() != "none" || locked() != "false" {
		t.Error("a presentation that does not match:", standing(), kept(), locked())
	}
	if s := submit("https://docs.google.com/presentation/d/private-deck/edit"); !strings.HasPrefix(s, "422") || !strings.Contains(standing(), "private") {
		t.Error("a private presentation:", s, standing())
	}
	// An older check must not decide about what was sent since.
	old := value(t, `select at::text from app.waiting where team_id = `+team)
	delete(decks, "google-is-down")
	submit("https://docs.google.com/presentation/d/google-is-down/edit")
	if got := value(t, `select app.finish_waiting(0, `+team+`, $1::text::timestamptz, 'followed', null)->>'status'`, old); got != "replaced" || kept() != "none" {
		t.Error("an old check accepted a new presentation:", got)
	}
	if s := submit("https://drive.google.com/file/d/good-deck-1/view"); !strings.HasPrefix(s, "200") || !strings.Contains(s, "accepted") || standing() != "none" {
		t.Error("a good deck after that:", s)
	}
	// ---- while every place is taken: the link is opened at once, and the template check comes later
	exec(t, `delete from app.submissions where team_id = `+team)
	for range cap(server.decks) {
		server.decks <- struct{}{}
	}
	try("good-deck-1", `"busy":true`, `"read":false`)
	want(t, call(lead, "POST", "/api/team/rounds/0/check", link("private-deck")), 422, "link_private")
	if s := submit("https://docs.google.com/presentation/d/private-deck/edit"); !strings.HasPrefix(s, "422") || !strings.Contains(s, "link_private") || !strings.Contains(standing(), "private") || locked() != "false" {
		t.Error("a private link was queued:", s, standing(), locked())
	}
	from := time.Now()
	if s := submit("https://docs.google.com/presentation/d/good-deck-1/edit"); !strings.HasPrefix(s, "200") || !strings.Contains(s, "waiting") || standing() != "waiting" || kept() != "none" || time.Since(from) > 3*time.Second {
		t.Error("a good link was not queued at once:", s, standing(), time.Since(from))
	}
	select {
	case <-server.hurry:
	default:
		t.Error("nobody was told that one is waiting")
	}
	for range cap(server.decks) {
		<-server.decks
	}
	want(t, call(lead, "POST", "/api/team/rounds/0/recheck", `{}`), 200, "") // its turn comes without the usual 30 seconds
	if standing() != "none" || value(t, state) != "followed" {
		t.Error("the queued one was not checked:", standing())
	}
	// ---- the option to accept what does not match, which keeps that status
	decks["google-is-down"] = gives(200, deckOf(good[0], good[1]))
	exec(t, `delete from app.submissions where team_id = `+team)
	if s := submit("https://docs.google.com/presentation/d/google-is-down/edit"); !strings.HasPrefix(s, "422") || kept() != "none" {
		t.Error("without the option it must be refused:", s)
	}
	lenient := J{"on": true, "template_id": id, "headings": []string{"1. Problem Statement", "2. Our Solution"}, "accept": true}
	put(lenient)
	if standing() != "waiting" || locked() != "true" {
		t.Error("turning the option on does not check the refused ones again:", standing())
	}
	want(t, call(chief, "POST", "/api/admin/rounds/0/recheck", `{}`), 200, "")
	reasons := `select coalesce(problems::text, 'none') from app.submissions where team_id = ` + team
	if standing() != "none" || value(t, state) != "wrong" || !strings.Contains(value(t, reasons), "is missing") {
		t.Error("it was not accepted as not matching:", standing())
	}
	if s := text(get(t, lead, "/api/team")); !strings.Contains(s, `"matches":false`) || !strings.Contains(s, `"unmatched":["`) {
		t.Error("the team is not told that it does not match:", s)
	}
	if s := call(chief, "GET", "/api/admin/rounds/0/teams", "").Body.String(); !strings.Contains(s, `"wrong"`) || !strings.Contains(s, "is missing") {
		t.Error("admins are not told that it does not match:", s)
	}
	// A PDF or a folder is taken as well, and the check says so before anything is sent.
	decks["a-pdf-file-1"] = gives(200, []byte("%PDF-1.7 not a deck"))
	for link, says := range map[string]string{"https://drive.google.com/file/d/a-pdf-file-1/view": "a PDF", "https://drive.google.com/drive/folders/abcdefghijk?usp=sharing": "A folder"} {
		w := call(lead, "POST", "/api/team/rounds/0/check", `{"link":"`+link+`"}`)
		if b := w.Body.String(); w.Code != 200 || !strings.Contains(b, says) || !strings.Contains(b, `"accept":true`) {
			t.Error("checking", link, w.Code, b)
		}
		if s := submit(link); !strings.HasPrefix(s, "200") || value(t, state) != "wrong" || !strings.Contains(value(t, reasons), says) {
			t.Error("sending", link, s, value(t, reasons))
		}
	}
	if s := submit("https://docs.google.com/presentation/d/private-deck/edit"); !strings.HasPrefix(s, "422") {
		t.Error("a private link was accepted:", s)
	}
	if s := submit("https://docs.google.com/presentation/d/not-a-deck-1/edit"); !strings.HasPrefix(s, "200") || value(t, state) != "wrong" {
		t.Error("another kind of file:", s)
	}
	if s := submit("https://docs.google.com/presentation/d/good-deck-1/edit"); !strings.HasPrefix(s, "200") || value(t, state) != "followed" || value(t, reasons) != "none" {
		t.Error("a good one afterwards keeps the old status:", s)
	}
	// ---- a link that never answers does not wait for ever
	stuck := `https://docs.google.com/presentation/d/never-answers/edit`
	hours := func(n, tries int) { // as if it was sent that long ago
		t.Helper()
		exec(t, fmt.Sprintf(`update app.waiting set at = now() - interval '%d hours', tries = %d`, n, tries))
		again(chief, "/api/admin/rounds/0/recheck")
	}
	exec(t, `delete from app.submissions where team_id = `+team)
	submit(stuck)
	hours(3, 9) // the tenth try, and it was sent more than two hours ago
	if standing() != "none" || value(t, state) != "wrong" || !strings.Contains(value(t, reasons), "2 hours") {
		t.Error("where all are accepted it was not marked:", standing())
	}
	put(J{"on": true, "template_id": id, "headings": []string{"1. Problem Statement", "2. Our Solution"}})
	exec(t, `delete from app.submissions where team_id = `+team)
	submit(stuck)
	if hours(3, 3); standing() != "waiting" {
		t.Error("refused after few tries:", standing())
	}
	if hours(1, 50); standing() != "waiting" {
		t.Error("refused after an hour:", standing())
	}
	exec(t, `delete from app.submissions where team_id = `+team)
	schedule(t, 0, "-4 hour", "-1 second")
	if hours(3, 9); !strings.Contains(standing(), "2 hours") || kept() != "none" {
		t.Error("it still waits:", standing())
	}
	exec(t, `select app.apply_deadlines()`)
	if s := value(t, `select state from app.entries where round_n = 0 and team_id = `+team); s != "disqualified" {
		t.Error("a link that never answers still avoids the deadline:", s)
	}
	exec(t, `update app.entries set state = 'active' where round_n = 0 and team_id = `+team)
	schedule(t, 0, "-1 hour", "1 hour")
	submit(stuck)
	if s := value(t, `select tries::text from app.waiting where team_id = `+team); s != "0" {
		t.Error("a new sending starts with old tries:", s)
	}
	// Many stuck at once is Google's trouble, so nobody is refused for it.
	for others, last := range map[int]string{9: "true", 10: "false"} {
		tx, err := owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		must := func(q string, args ...any) {
			t.Helper()
			if _, err := tx.Exec(t.Context(), q, args...); err != nil {
				t.Fatal(err)
			}
		}
		must(`with p as (insert into app.users (google_sub, email, name, role) select 'stuck' || i, 'stuck' || i || '@vitstudent.ac.in', 'S', 'participant' from generate_series(1, $1::int) i returning id),
			x as (insert into app.teams (name, code, statement_id, lead_id) select 'STUCK ' || row_number() over (), 'STUCKAB' || chr(64 + (row_number() over ())::int), (select statement_id from app.teams where id = `+team+`), id from p returning id, lead_id),
			e as (insert into app.entries (team_id, round_n) select id, 0 from x on conflict do nothing) select 1`, others)
		must(`insert into app.entries (team_id, round_n) select id, 0 from app.teams where name like 'STUCK %' on conflict do nothing`)
		must(`insert into app.waiting (round_n, team_id, description, links, by_id) select 0, id, 'x', '{}', lead_id from app.teams where name like 'STUCK %'`)
		must(`update app.waiting set at = now() - interval '3 hours', tried_at = now() - interval '1 hour', tries = 20`)
		var got string
		if err := tx.QueryRow(t.Context(), `select app.claim_waiting(0, `+team+`, 1)->0->>'last'`).Scan(&got); err != nil || got != last {
			t.Errorf("with %d other teams stuck, last is %s: %v", others, got, err)
		}
		tx.Rollback(t.Context())
	}
	exec(t, `update app.rounds set disqualify_late = false where n = 0`)
	for range 4 { // six people, which joining never allows
		_, id := entrant2(t, "man")
		exec(t, `insert into app.members (user_id, team_id) select $1, id from app.teams where name = 'DECK HANDS'`, id)
	}
	if s := submit("https://drive.google.com/file/d/good-deck-1/view"); !strings.HasPrefix(s, "422") || !strings.Contains(s, "team_large") {
		t.Error("a team of six submitted:", s)
	}
	if s := text(get(t, lead, "/api/team")); !strings.Contains(s, `"Our Solution"`) && !strings.Contains(s, "2. Our Solution") || strings.Contains(s, "blank") {
		t.Error("the team is not told the slides:", s)
	}

}

// Small files made to unpack to far more than a real deck are refused at once, without filling the memory.
func TestDeckBombs(t *testing.T) {
	pack := func(slides int, xml string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for i := range slides {
			method := zip.Store // packing takes longer than the check, so only one of them is packed
			if slides == 1 {
				method = zip.Deflate
			}
			w, _ := z.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("ppt/slides/slide%d.xml", i+1), Method: method})
			io.WriteString(w, `<p:sld xmlns:a="a" xmlns:p="p">`+xml+`</p:sld>`)
		}
		z.Close()
		return b.Bytes()
	}
	long := func(s string, size int) string { return strings.Repeat(s, size/len(s)) }
	var parts bytes.Buffer
	z := zip.NewWriter(&parts)
	for i := range maxParts + 1 {
		z.Create(fmt.Sprint(i))
	}
	z.Close()
	k := deckRules{Slides: []deckSlide{{Name: "Our Solution"}}}
	for what, x := range map[string]struct {
		file  []byte
		heavy bool
	}{
		"text on every slide":  {pack(40, "<p:sp><a:t>"+long("word ", 4<<20-200)+"</a:t></p:sp>"), true},
		"space on every slide": {pack(40, long(" ", 4<<20-200)), true},
		"one huge slide":       {pack(1, long(" ", 30<<20)), true},
		"many tiny boxes":      {pack(10, long("<p:sp><a:t>a</a:t></p:sp>", 3<<20)), true},
		"many files":           {parts.Bytes(), true},
		"deep nesting":         {pack(3, long("<a:x>", 1<<20)), false},
		"boxes in boxes":       {pack(3, "<p:sp><a:t>"+long("word ", 400000)+"</a:t>"+long("<p:sp>", 1<<20)), false},
	} {
		var before, after runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&before)
		from := time.Now()
		deck, err := readDeck(t.Context(), x.file)
		k.check(deck)
		took := time.Since(from)
		runtime.ReadMemStats(&after)
		t.Logf("%s: %.2f MB sent, %v, %d MB used in all, %v", what, float64(len(x.file))/1e6, took.Round(time.Millisecond), (after.TotalAlloc-before.TotalAlloc)>>20, err)
		if err == nil || x.heavy != errors.Is(err, errHeavy) || took > 30*time.Second {
			t.Errorf("%s: %v in %v", what, err, took)
		}
	}
	// A real deck with a lot on it is still read.
	deck, err := readDeck(t.Context(), pack(100, "<p:sp><a:t>Our Solution</a:t></p:sp>"+strings.Repeat("<p:sp><p:spPr><a:x a='"+long("1", 9000)+"'/></p:spPr><a:t>"+long("our own words ", 150)+"</a:t></p:sp>", 30)))
	if err != nil || len(deck) != 100 || len(k.check(deck)) != 0 {
		t.Error("a large real deck was refused:", err)
	}
	// Nothing goes on after the request has ended.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := readDeck(ctx, deckOf([2]string{"a", "b"})); !errors.Is(err, errUnread) {
		t.Error("read after the end:", err)
	}
}

// Each ready-made template passes for a presentation only once every slide has been filled in.
func TestReadyMadeTemplates(t *testing.T) {
	chief, _ := login(t, "admin")
	defer exec(t, `update app.rounds set deck_check = null where n = 0`)
	exec(t, `update app.rounds set published_at = null where n = 0`)
	for n := range 3 {
		id := value(t, fmt.Sprintf(`select template_id::text from app.ready_rounds where n = %d`, n))
		var body []byte
		if err := owner.QueryRow(t.Context(), `select body from app.files where id = $1`, id).Scan(&body); err != nil {
			t.Fatal(err)
		}
		deck, err := readDeck(t.Context(), body)
		if err != nil {
			t.Fatal(err)
		}
		names := []string{}
		for _, s := range deck {
			names = append(names, s.title)
		}
		want(t, call(chief, "PUT", "/api/admin/rounds/0/check", text(J{"on": true, "template_id": id, "headings": names, "most": 20})), 200, "")
		var k deckRules
		json.Unmarshal([]byte(value(t, `select deck_check::text from app.rounds where n = 0`)), &k)
		if wrong := k.check(deck); len(wrong) != len(deck) {
			t.Errorf("round %d: the empty template should fail on all %d slides: %v", n, len(deck), wrong)
		}
		for i := range deck {
			deck[i].all += " our own words"
		}
		if wrong := k.check(deck); len(wrong) > 0 {
			t.Errorf("round %d: a filled-in template should pass: %v", n, wrong)
		}
	}
}

// A heading counts wherever it is on its slide, in any case, numbering or box, but not inside other text.
func TestMovedHeadings(t *testing.T) {
	box := func(s string) string {
		return `<p:sp><p:txBody><a:p><a:r><a:rPr sz="900" b="1"/><a:t>` + s + `</a:t></a:r></a:p></p:txBody></p:sp>`
	}
	read := func(parts ...string) slideText {
		left := maxDeckText
		s, err := readSlide(strings.NewReader(`<p:sld xmlns:a="a" xmlns:p="p">`+strings.Join(parts, "")+`</p:sld>`), &left)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	k := deckRules{Slides: []deckSlide{{Name: "2. Our Solution", Blank: "2oursolutiondescribeit"}}}
	body := box("We make the queues at every counter shorter")
	for what, x := range map[string]struct {
		slide slideText
		ok    bool
	}{
		"at the top":           {read(box("Our Solution"), body), true},
		"at the bottom":        {read(body, box("OUR SOLUTION:")), true},
		"another number":       {read(body, box("5) our  solution")), true},
		"in a sentence":        {read(body, box("Later we explain our solution in full")), false},
		"another heading":      {read(box("Our Idea"), body), false},
		"moved, not filled in": {read(box("2. Our Solution"), box("Describe it")), false},
	} {
		if got := len(k.check([]slideText{x.slide})) == 0; got != x.ok {
			t.Errorf("%s: accepted is %v", what, got)
		}
	}
}

// Turning the check off accepts pending submissions and avoids round_published errors, while mismatched headings are refused.
func TestSaveDeckCheckFixes(t *testing.T) {
	openRegistration(t)
	defer exec(t, `update app.rounds set opens_at = null, closes_at = null, template_id = null, deck_check = null, published_at = null, disqualify_late = false where n = 0`)
	defer exec(t, `delete from app.waiting`)
	defer exec(t, `delete from app.submissions`)
	defer exec(t, `update app.statements set published = false where code = 'DF-1'`)
	defer exec(t, `update app.tracks set published = false where name = 'DeckFixes'`)
	defer exec(t, `update app.teams set deleted_at = now() where name = 'DECK FIXES'`)

	chief, _ := login(t, "admin")
	lead, _ := entrant2(t, "woman")
	mate, _ := entrant2(t, "man")
	want(t, call(chief, "POST", "/api/admin/content/tracks", `{"name":"DeckFixes","summary":"","published":true}`), 200, "")
	track := value(t, `select id::text from app.tracks where name = 'DeckFixes'`)
	want(t, call(chief, "POST", "/api/admin/content/statements", `{"track_id":"`+track+`","code":"DF-1","title":"DeckFixes","body":"x","published":true}`), 200, "")
	want(t, call(lead, "POST", "/api/team", `{"name":"DECK FIXES","statement_id":"`+value(t, `select id::text from app.statements where code = 'DF-1'`)+`"}`), 200, "")
	want(t, call(mate, "POST", "/api/team/join", `{"code":"`+at(get(t, lead, "/api/team"), "team", "code").(string)+`"}`), 200, "")

	w := file(chief, "t.pptx", deckOf([2]string{"1. Problem", "Describe it"}, [2]string{"2. Solution", "Describe it"}))
	want(t, w, 200, "")
	var uploaded struct{ ID string }
	json.Unmarshal(w.Body.Bytes(), &uploaded)

	schedule(t, 0, "-1 hour", "1 hour")
	exec(t, `update app.rounds set published_at = null where n = 0`)

	// HIGH-02: rejecting headings that do not belong to the chosen template.
	want(t, call(chief, "PUT", "/api/admin/rounds/0/check", text(J{"on": true, "template_id": uploaded.ID, "headings": []string{"3. Stale Slide"}})), 422, "bad_content")

	// HIGH-01: missing round vs published round error codes.
	want(t, call(chief, "PUT", "/api/admin/rounds/99/check", `{"on":false}`), 404, "not_found")
	exec(t, `update app.rounds set published_at = now() where n = 0`)
	want(t, call(chief, "PUT", "/api/admin/rounds/0/check", `{"on":false}`), 409, "already_published")
	exec(t, `update app.rounds set published_at = null where n = 0`)

	// HIGH-04: pending waiting rows are promoted when turning the check off (including over an existing submission) so publishing succeeds.
	want(t, call(chief, "PUT", "/api/admin/rounds/0/check", text(J{"on": true, "template_id": uploaded.ID, "headings": []string{"1. Problem"}})), 200, "")
	before := server.web
	defer func() { server.web = before }()
	goodDeck := deckOf([2]string{"1. Problem", "Real content here"}, [2]string{"2. Solution", "More content here"})
	server.web = fakeWeb(func(r *http.Request) (*http.Response, error) {
		if strings.Contains(r.URL.String(), "good-deck-1") {
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(goodDeck))}, nil
		}
		return nil, fmt.Errorf("down")
	})

	want(t, call(lead, "PUT", "/api/team/rounds/0", `{"description":"`+words(250)+`","links":{"ppt":"https://docs.google.com/presentation/d/good-deck-1/edit"}}`), 200, "")
	want(t, call(lead, "PUT", "/api/team/rounds/0", `{"description":"`+words(250)+`","links":{"ppt":"https://docs.google.com/presentation/d/pending-deck-1/edit"}}`), 200, "")
	team := `(select id from app.teams where name = 'DECK FIXES')`
	if value(t, `select count(*)::text from app.waiting where team_id = `+team+` and problems is null`) != "1" {
		t.Fatal("pending submission was not queued in waiting")
	}
	schedule(t, 0, "-2 hour", "-1 second")
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 409, "decks_waiting")
	want(t, call(chief, "PUT", "/api/admin/rounds/0/check", `{"on":false}`), 200, "")
	select {
	case <-server.hurry:
	default:
	}
	if value(t, `select count(*)::text from app.waiting where team_id = `+team) != "0" {
		t.Error("waiting row remained after disabling template check")
	}
	if value(t, `select deck from app.submissions where team_id = `+team) != "unread" {
		t.Error("promoted submission was not marked unread")
	}
	if !strings.Contains(value(t, `select links->>'ppt' from app.submissions where team_id = `+team), "pending-deck-1") {
		t.Error("promoted submission did not overwrite prior submission via on conflict")
	}
	want(t, call(chief, "POST", "/api/admin/rounds/0/publish", `{}`), 200, "")
	exec(t, `update app.entries set state = 'active' where round_n = 0 and team_id = `+team)
}

// How many decks one server checks in a rush, when Google takes a second to answer. Run with RUSH=1.
func TestDeckRush(t *testing.T) {
	if os.Getenv("RUSH") == "" {
		t.Skip()
	}
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	pic, _ := z.CreateHeader(&zip.FileHeader{Name: "ppt/media/image1.png", Method: zip.Store})
	noise := make([]byte, 3<<20)
	rand.Read(noise)
	pic.Write(noise)
	for i := range 12 {
		w, _ := z.Create(fmt.Sprintf("ppt/slides/slide%d.xml", i+1))
		fmt.Fprintf(w, `<p:sld xmlns:a="a" xmlns:p="p"><p:sp><p:txBody><a:p><a:r><a:t>%s</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>Heading %d</a:t></a:r></a:p></p:txBody></p:sp></p:sld>`, strings.Repeat("our own words ", 60), i+1)
	}
	z.Close()
	k := &deckRules{}
	for i := range 12 {
		k.Slides = append(k.Slides, deckSlide{Name: fmt.Sprintf("Heading %d", i+1)})
	}
	before := server.web
	defer func() { server.web = before }()
	server.web = fakeWeb(func(r *http.Request) (*http.Response, error) {
		select {
		case <-time.After(time.Second):
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(b.Bytes()))}, nil
	})
	for _, x := range []struct {
		decks int
		over  time.Duration
	}{{500, 0}, {4500, 0}, {1000, 40 * time.Second}} {
		var read, unread, bad atomic.Int64
		var most uint64
		stop := make(chan struct{})
		go func() {
			var m runtime.MemStats
			for {
				select {
				case <-stop:
					return
				case <-time.After(100 * time.Millisecond):
					runtime.ReadMemStats(&m)
					most = max(most, m.Sys-m.HeapReleased)
				}
			}
		}()
		from := time.Now()
		var wg sync.WaitGroup
		for i := range x.decks {
			wg.Go(func() {
				time.Sleep(x.over * time.Duration(i) / time.Duration(x.decks))
				state, wrong, err := server.checkDeck(t.Context(), k, "https://docs.google.com/presentation/d/abcdefghijk/edit", 18*time.Second)
				switch {
				case err != nil || len(wrong) > 0:
					bad.Add(1)
				case state == "followed":
					read.Add(1)
				default:
					unread.Add(1)
				}
			})
		}
		wg.Wait()
		close(stop)
		t.Logf("%d decks over %v: %d checked, %d accepted unchecked, %d wrongly refused, in %v, %d MB", x.decks, x.over, read.Load(), unread.Load(), bad.Load(), time.Since(from).Round(time.Second), most>>20)
		if bad.Load() > 0 {
			t.Error("good decks were refused")
		}
	}
}

// A rush at a deadline through the whole path: every deck that could not be checked at once is accepted later by itself.
func TestDeckRushSettles(t *testing.T) {
	if os.Getenv("RUSH") == "" {
		t.Skip()
	}
	const teams = 2000
	good := deckOf([2]string{"Our solution", "Shorter queues"})
	before := server.web
	defer func() { server.web = before }()
	server.web = fakeWeb(func(r *http.Request) (*http.Response, error) {
		select {
		case <-time.After(time.Second):
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(good))}, nil
	})
	exec(t, `insert into app.tracks (name, published) values ('Rush', true)`)
	exec(t, `insert into app.statements (track_id, code, title, body, published) select id, 'RU-1', 'Rush', 'x', true from app.tracks where name = 'Rush'`)
	exec(t, `insert into app.users (email, role) select 'rush' || g || '@vitstudent.ac.in', 'participant' from generate_series(1, 2000) g`)
	exec(t, `insert into app.teams (name, code, lead_id, statement_id) select 'RUSH ' || substr(email, 5, position('@' in email) - 5), app.new_code(), u.id, (select id from app.statements where code = 'RU-1') from app.users u where email like 'rush%'`)
	exec(t, `insert into app.entries (team_id, round_n) select id, 0 from app.teams where name like 'RUSH %'`)
	exec(t, `insert into app.waiting (round_n, team_id, description, links, by_id, tried_at) select 0, id, 'x', '{"ppt":"https://docs.google.com/presentation/d/abcdefghijk/edit"}', lead_id, now() - interval '1 minute' from app.teams where name like 'RUSH %'`)
	exec(t, `update app.rounds set published_at = null, deck_check = '{"slides":[{"name":"Our solution"}],"most":0}' where n = 0`)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	from := time.Now()
	go server.waiting(ctx)
	for value(t, `select count(*)::text from app.waiting where problems is null`) != "0" {
		if time.Since(from) > 3*time.Minute {
			t.Fatal("still waiting: ", value(t, `select count(*)::text from app.waiting`))
		}
		time.Sleep(500 * time.Millisecond)
	}
	if n := value(t, `select count(*)::text from app.submissions b join app.teams x on x.id = b.team_id where x.name like 'RUSH %' and b.deck = 'followed'`); n != fmt.Sprint(teams) {
		t.Errorf("%s of %d accepted", n, teams)
	}
	t.Logf("%d waiting decks accepted by one server in %v", teams, time.Since(from).Round(time.Second))
}
