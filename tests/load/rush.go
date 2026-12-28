package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ask is send for the few setting-up requests whose answer matters.
func ask(method, path, body, cookie string, into any) {
	r, _ := http.NewRequest(method, "http://web"+path, strings.NewReader(body))
	r.Header.Set("X-Test-IP", "10.9.0.1")
	r.Header.Set("Cookie", cookie)
	r.Header.Set("Content-Type", "application/json")
	w, err := client.Do(r)
	if err != nil {
		panic(err)
	}
	defer w.Body.Close()
	b, _ := io.ReadAll(w.Body)
	if w.StatusCode != 200 {
		panic(path + " " + string(b))
	}
	if into != nil {
		json.Unmarshal(b, into)
	}
}

func signIn(email, ip string) (result, string) {
	r, w := send("sign in", "POST", "/api/auth/test", `{"email":"`+email+`"}`, ip, "")
	if w == nil || len(w.Cookies()) == 0 {
		return r, ""
	}
	return r, w.Cookies()[0].Name + "=" + w.Cookies()[0].Value
}

// rush is registration day and the last seconds before a deadline, one after the other.
func rush() {
	const people, teams = 8000, 1500
	_, chief := signIn("admin.test@vit.ac.in", "10.9.0.1")
	at := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	ask("PUT", "/api/admin/event", `{"registration_opens_at":"`+at(-time.Hour)+`","registration_closes_at":"`+at(time.Hour)+`","open_text":"","closed_text":"","bar_text":"","bar_on":false}`, chief, nil)
	ask("POST", "/api/admin/content/tracks", `{"name":"Rush","summary":"","published":true}`, chief, nil)
	var c struct {
		Tracks     []struct{ ID, Name string }
		Statements []struct{ ID, Code string }
	}
	ask("GET", "/api/admin/content", "", chief, &c)
	ask("POST", "/api/admin/content/statements", `{"track_id":"`+c.Tracks[0].ID+`","code":"R-1","title":"Rush","body":"x","published":true}`, chief, nil)
	ask("GET", "/api/admin/content", "", chief, &c)
	statement := c.Statements[0].ID
	ask("PUT", "/api/admin/rounds/0", `{"name":"Round 0","opens_at":"`+at(-time.Hour)+`","closes_at":"`+at(time.Hour)+`","fields":[{"key":"ppt","label":"Slides","kind":"drive","required":true}],"disqualify_late":true}`, chief, nil)

	var mu sync.Mutex
	var all []result
	keep := func(r result) { mu.Lock(); all = append(all, r); mu.Unlock() }
	ip := func(i int) string { return fmt.Sprintf("10.3.%d.%d", i/250, i%250) }
	from := time.Now()
	// each runs f for everyone, starting them spread evenly over a time.
	each := func(n int, over time.Duration, f func(i int)) {
		var wg sync.WaitGroup
		for i := range n {
			wg.Go(func() { time.Sleep(time.Duration(rand.Int64N(int64(over)))); f(i) })
		}
		wg.Wait()
	}
	cookies := make([]string, people)
	each(people, 15*time.Second, func(i int) {
		r, k := signIn(fmt.Sprintf("rush%d.test@vitstudent.ac.in", i), ip(i))
		cookies[i] = k
		keep(r)
	})
	codes := make([]string, teams)
	each(teams*2, 10*time.Second, func(i int) {
		gender := []string{"woman", "man"}[i/teams]
		r, _ := send("save details", "PUT", "/api/me/profile", fmt.Sprintf(`{"gender":"%s","reg_no":"24RSH%04d","phone":"9876543210"}`, gender, i), ip(i), cookies[i])
		keep(r)
	})
	each(teams, 10*time.Second, func(i int) {
		r, _ := send("create a team", "POST", "/api/team", fmt.Sprintf(`{"name":"RUSH %d","statement_id":"%s"}`, i, statement), ip(i), cookies[i])
		keep(r)
		if r.ok {
			var t struct{ Team struct{ Code string } }
			ask("GET", "/api/team", "", cookies[i], &t)
			codes[i] = t.Team.Code
			r, _ = send("join a team", "POST", "/api/team/join", `{"code":"`+codes[i]+`"}`, ip(teams+i), cookies[teams+i])
			keep(r)
		}
	})
	words := strings.TrimSpace(strings.Repeat("idea ", 220))
	each(teams, 5*time.Second, func(i int) {
		for range 2 { // many send once more at the end
			r, _ := send("submit", "PUT", "/api/team/rounds/0", `{"description":"`+words+`","links":{"ppt":"https://drive.google.com/file/d/abcdefghijk/view"}}`, ip(i), cookies[i])
			keep(r)
		}
	})
	var rounds []struct{ Teams, Submitted int }
	ask("GET", "/api/admin/rounds", "", chief, &rounds)
	fmt.Printf("  %d teams, %d submitted\n", rounds[0].Teams, rounds[0].Submitted)
	report(all, int(time.Since(from).Seconds()), 0)
	if rounds[0].Submitted != teams {
		panic("some submissions are missing")
	}
}
