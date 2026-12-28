// Sends many people to the site at once and reports how it copes. Run through tests/load.sh.
//
//	main <seconds> <visitors> <students> <failures allowed, in thousandths>
package main

import (
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var client = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 4000}}

type result struct {
	kind string
	took time.Duration
	ok   bool
	why  string
}

func send(kind, method, path, body, ip, cookie string) (result, *http.Response) {
	r, _ := http.NewRequest(method, "http://web"+path, strings.NewReader(body))
	r.Header.Set("X-Test-IP", ip)
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		r.Header.Set("Cookie", cookie)
	}
	from := time.Now()
	w, err := client.Do(r)
	if err != nil {
		return result{kind, time.Since(from), false, "no answer"}, nil
	}
	io.Copy(io.Discard, w.Body)
	w.Body.Close()
	return result{kind, time.Since(from), w.StatusCode == 200, strconv.Itoa(w.StatusCode)}, w
}

func main() {
	if os.Args[1] == "rush" {
		rush()
		return
	}
	arg := func(i int) int { n, _ := strconv.Atoi(os.Args[i]); return n }
	seconds, visitors, students, allowed := arg(1), arg(2), arg(3), arg(4)
	var mu sync.Mutex
	var all []result
	var wg sync.WaitGroup
	keep := func(list []result) { mu.Lock(); all = append(all, list...); mu.Unlock() }
	end := time.Now().Add(time.Duration(seconds) * time.Second)
	pause := func(most int) { time.Sleep(time.Duration(500+rand.IntN(most)) * time.Millisecond) }

	for i := range visitors {
		wg.Go(func() {
			var mine []result
			time.Sleep(time.Duration(rand.IntN(1500)) * time.Millisecond)
			ip := fmt.Sprintf("10.1.%d.%d", i/250, i%250)
			for time.Now().Before(end) {
				for _, p := range []string{"/", "/api/me", "/api/content"} {
					r, _ := send("visitor "+p, "GET", p, "", ip, "")
					mine = append(mine, r)
				}
				pause(1500)
			}
			keep(mine)
		})
	}
	for i := range students {
		wg.Go(func() {
			var mine []result
			time.Sleep(time.Duration(rand.IntN(1500)) * time.Millisecond)
			ip := fmt.Sprintf("10.2.%d.%d", i/250, i%250)
			r, w := send("sign in", "POST", "/api/auth/test", fmt.Sprintf(`{"email":"load%d.test@vitstudent.ac.in"}`, i), ip, "")
			mine = append(mine, r)
			cookie := ""
			if w != nil && len(w.Cookies()) > 0 {
				cookie = w.Cookies()[0].Name + "=" + w.Cookies()[0].Value
			}
			for n := 0; cookie != "" && time.Now().Before(end); n++ {
				r, _ := send("student reads", "GET", "/api/me", "", ip, cookie)
				if n%4 == 0 {
					mine = append(mine, r)
					r, _ = send("student saves", "PUT", "/api/me/profile", fmt.Sprintf(`{"gender":"woman","reg_no":"24%c%c%c%04d","phone":"9876543210"}`, 'A'+i/10000%26, 'L', 'D', i%10000), ip, cookie)
				}
				mine = append(mine, r)
				pause(1000)
			}
			keep(mine)
		})
	}
	wg.Wait()
	report(all, seconds, allowed)
}

func report(all []result, seconds, allowed int) {
	kinds, bad, why := map[string][]time.Duration{}, 0, map[string]int{}
	for _, r := range all {
		kinds[r.kind] = append(kinds[r.kind], r.took)
		if !r.ok {
			bad++
			why[r.kind+" "+r.why]++
		}
	}
	names := []string{}
	for k := range kinds {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		d := kinds[k]
		sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
		at := func(p float64) int64 { return d[int(float64(len(d)-1)*p)].Milliseconds() }
		fmt.Printf("  %-22s %7d requests   half within %4d ms   95%% within %4d ms   99%% within %4d ms\n", k, len(d), at(.5), at(.95), at(.99))
	}
	fmt.Printf("  %d requests, %d a second, %d failed %v\n", len(all), len(all)/max(1, seconds), bad, why)
	if len(all) == 0 || bad*1000 > len(all)*allowed {
		fmt.Println("  FAIL")
		os.Exit(1)
	}
	fmt.Println("  ok")
}
