package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

// The template check. An admin uploads the template and picks which of its slides every deck must have. When a team
// submits, the server fetches the shared deck and looks for each of those headings, and for slides left as they were.

type deckSlide struct {
	Name  string `json:"name"`
	Blank string `json:"blank,omitempty"` // the slide's words in the untouched template
}

type deckRules struct {
	Slides []deckSlide `json:"slides"`
	Most   int         `json:"most"`             // the most slides a deck may have; 0 is no limit
	Field  string      `json:"field,omitempty"`  // which link is the deck
	Accept bool        `json:"accept,omitempty"` // take those that do not match too, marked as such
}

const (
	maxDeck     = 40 << 20
	smallDeck   = 5 << 20 // most are smaller; only a few larger ones are read at once
	maxSlideXML = 4 << 20
	maxDeckXML  = 48 << 20 // all the slides of a deck together, once unpacked
	maxDeckText = 2 << 20  // the words kept of them
	maxParts    = 20000    // files inside a .pptx
)

// errHeavy is a deck that unpacks to far more than a real one does. A small file can unpack to over a gigabyte.
var errHeavy = errors.New("the deck unpacks to too much")

type slideText struct {
	title, all string
	boxes      []string // the short text boxes, any of which can be the heading
}

var slideName = regexp.MustCompile(`^ppt/slides/slide(\d{1,4})\.xml$`)

// openDeck reads a deck once there is a place for it, since unpacking takes memory and processor time.
func (a *app) openDeck(ctx context.Context, b []byte) ([]slideText, error) {
	select {
	case a.reading <- struct{}{}:
		defer func() { <-a.reading }()
	case <-ctx.Done():
		return nil, errUnread
	}
	return readDeck(ctx, b)
}

// readDeck reads the words on every slide of a .pptx. It reads only the slides, and only so much of them.
func readDeck(ctx context.Context, b []byte) ([]slideText, error) {
	if bytes.Count(b, []byte("PK\x01\x02")) > maxParts { // the mark in front of each file in the list of contents
		return nil, errHeavy
	}
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return nil, err
	}
	type numbered struct {
		n int
		slideText
	}
	var found []numbered
	xmlLeft, textLeft := int64(maxDeckXML), maxDeckText
	for _, f := range z.File {
		m := slideName.FindStringSubmatch(f.Name)
		if m == nil {
			continue
		}
		if len(found) == 300 {
			return nil, errors.New("too many slides")
		}
		if ctx.Err() != nil {
			return nil, errUnread
		}
		var n int
		fmt.Sscan(m[1], &n)
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		most := min(maxSlideXML, xmlLeft)
		part := &io.LimitedReader{R: r, N: most + 1}
		s, err := readSlide(part, &textLeft)
		r.Close()
		if part.N <= 0 {
			return nil, errHeavy
		}
		xmlLeft -= most + 1 - part.N
		if err != nil {
			return nil, err
		}
		found = append(found, numbered{n, s})
	}
	if len(found) == 0 {
		return nil, errors.New("no slides")
	}
	slices.SortFunc(found, func(a, b numbered) int { return a.n - b.n })
	out := make([]slideText, len(found))
	for i, f := range found {
		out[i] = f.slideText
	}
	return out, nil
}

// readSlide collects a slide's text. Its title is the title box, or else the first text on it. left is how much text
// the deck may still have.
func readSlide(r io.Reader, left *int) (slideText, error) {
	d := xml.NewDecoder(r)
	var all, shape strings.Builder
	var title, first string
	var boxes []string
	inText, isTitle, number, depth := false, false, false, 0
	for {
		if *left < 0 {
			return slideText{}, errHeavy
		}
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return slideText{}, err
		}
		switch t := t.(type) {
		case xml.StartElement:
			if depth++; depth > 200 {
				return slideText{}, errors.New("nested too deeply")
			}
			switch t.Name.Local {
			case "sp":
				shape.Reset()
				isTitle = false
			case "ph":
				for _, a := range t.Attr {
					isTitle = isTitle || a.Name.Local == "type" && (a.Value == "title" || a.Value == "ctrTitle")
				}
			case "fld": // slide numbers and dates, which change by themselves
				number = true
			case "t":
				inText = !number
			}
		case xml.EndElement:
			depth--
			switch t.Name.Local {
			case "fld":
				number = false
			case "t":
				inText = false
			case "p", "br":
				*left--
				all.WriteByte(' ')
				shape.WriteByte(' ')
			case "sp":
				s := strings.Join(strings.Fields(shape.String()), " ")
				shape.Reset()
				if isTitle && title == "" {
					title = s
				}
				if first == "" {
					first = s
				}
				if s != "" && len(s) <= 400 {
					*left -= 64 // a box takes room even when its text is short
					boxes = append(boxes, s)
				}
			}
		case xml.CharData:
			if inText {
				if *left -= len(t); *left < 0 {
					return slideText{}, errHeavy
				}
				all.Write(t)
				shape.Write(t)
			}
		}
	}
	if title == "" {
		title = first
	}
	if c := []rune(title); len(c) > 100 {
		title = string(c[:100])
	}
	return slideText{title, all.String(), boxes}, nil
}

// plain leaves only letters and digits, so numbering, case, spacing and punctuation make no difference.
func plain(s string) string {
	return strings.Map(func(c rune) rune {
		if unicode.IsLetter(c) || unicode.IsDigit(c) {
			return unicode.ToLower(c)
		}
		return -1
	}, s)
}

var numbering = regexp.MustCompile(`^[^\pL]+`)

// heading is plain without a number in front, so "2. Our Solution" and "Our solution" are the same.
func heading(s string) string {
	if h := plain(numbering.ReplaceAllString(s, "")); h != "" {
		return h
	}
	return plain(s)
}

// check says what is wrong with a deck, in words for the team.
func (k deckRules) check(deck []slideText) []string {
	var wrong []string
	words, alone := make([]string, len(deck)), make([]map[string]bool, len(deck)) // the headings alone in a box
	for i, s := range deck {
		words[i], alone[i] = plain(s.all), map[string]bool{}
		for _, b := range s.boxes {
			alone[i][heading(b)] = true
		}
	}
	for _, want := range k.Slides {
		have, filled, name := false, false, heading(want.Name)
		for i, w := range words {
			// The heading is in the slide's title, or its text starts with it, after a number perhaps, or it is
			// alone in a text box anywhere on the slide. How it looks makes no difference.
			at := strings.Index(w, name)
			if at >= 0 && (at < 4 || alone[i][name] || strings.Contains(plain(deck[i].title), name)) {
				have = true
				filled = filled || want.Blank == "" || w != want.Blank
			}
		}
		if !have {
			wrong = append(wrong, fmt.Sprintf("The slide \"%s\" is missing.", want.Name))
		} else if !filled {
			wrong = append(wrong, fmt.Sprintf("The slide \"%s\" has not been filled in.", want.Name))
		}
	}
	if k.Most > 0 && len(deck) > k.Most {
		wrong = append(wrong, fmt.Sprintf("There are %d slides. The most allowed is %d.", len(deck), k.Most))
	}
	return wrong
}

var deckLink = regexp.MustCompile(`^https://(docs\.google\.com/presentation|drive\.google\.com/file)/d/([\w-]{10,100})(?:[/?#]|$)`)

func deckAddress(link string) string {
	if m := deckLink.FindStringSubmatch(link); m != nil {
		if strings.HasPrefix(m[1], "docs") {
			return "https://docs.google.com/presentation/d/" + m[2] + "/export/pptx"
		}
		return "https://drive.usercontent.google.com/download?export=download&confirm=t&id=" + m[2]
	}
	if u, err := url.Parse(link); err == nil && u.Scheme == "https" && u.Host == "drive.google.com" && u.Path == "/open" {
		if id := u.Query().Get("id"); regexp.MustCompile(`^[\w-]{10,100}$`).MatchString(id) {
			return "https://drive.usercontent.google.com/download?export=download&confirm=t&id=" + id
		}
	}
	return ""
}

// Google's own addresses, the only ones a deck is ever fetched from.
func googleHost(h string) bool {
	return checkedHosts[h] && h != "github.com" || h == "drive.usercontent.google.com" || strings.HasSuffix(h, ".googleusercontent.com")
}

// deckWrong refuses a submission and lists why.
type deckWrong []string

func (deckWrong) Error() string { return "deck_wrong" }

var errUnread = errors.New("the deck could not be read just now")

func (a *app) fetchDeck(ctx context.Context, link string) ([]slideText, error) {
	at := deckAddress(link)
	if at == "" {
		return nil, fail("deck_link")
	}
	// Not all at once: each deck is held in memory while it is read. At most 32 of 5 MB and 4 of 40 MB.
	select {
	case a.decks <- struct{}{}:
		defer func() { <-a.decks }()
	case <-ctx.Done():
		return nil, errUnread
	}
	private := false
	c := http.Client{Transport: a.web, CheckRedirect: func(to *http.Request, via []*http.Request) error {
		private = private || to.URL.Hostname() == "accounts.google.com"
		if len(via) > 5 || to.URL.Scheme != "https" || to.URL.Port() != "" || !googleHost(to.URL.Hostname()) {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, at, nil)
	if err != nil {
		return nil, errUnread
	}
	res, err := c.Do(req)
	if err != nil {
		return nil, errUnread
	}
	defer res.Body.Close()
	switch {
	case private || res.StatusCode == 401 || res.StatusCode == 403:
		return nil, fail("link_private")
	case res.StatusCode == 404 || res.StatusCode == 410:
		return nil, fail("link_dead")
	case res.StatusCode != 200:
		return nil, errUnread
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, smallDeck))
	if err == nil && len(b) == smallDeck {
		select {
		case a.bigDecks <- struct{}{}:
			defer func() { <-a.bigDecks }()
		case <-ctx.Done():
			return nil, errUnread
		}
		var rest []byte
		rest, err = io.ReadAll(io.LimitReader(res.Body, maxDeck+1-smallDeck))
		b = append(b, rest...)
	}
	if err != nil {
		return nil, errUnread
	}
	if len(b) > maxDeck {
		return nil, fail("deck_large")
	}
	deck, err := a.openDeck(ctx, b)
	switch {
	case errors.Is(err, errUnread):
		return nil, err
	case errors.Is(err, errHeavy):
		return nil, fail("deck_heavy")
	case err != nil:
		return nil, fail("deck_kind")
	}
	return deck, nil
}

// checkDeck answers with what is wrong. If Google is slow or down the deck counts as unread rather than wrong, and is
// checked again later.
func (a *app) checkDeck(ctx context.Context, k *deckRules, link string, most time.Duration) (state string, wrong []string, err error) {
	ctx, cancel := context.WithTimeout(ctx, most)
	defer cancel()
	deck, err := a.fetchDeck(ctx, link)
	if errors.Is(err, errUnread) {
		slog.Warn("deck not checked")
		return "unread", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	return "followed", k.check(deck), nil
}

// heldDeck is something a team sent that is not accepted until its presentation matches the template.
type heldDeck struct {
	Round int        `json:"round"`
	Team  string     `json:"team"`
	At    time.Time  `json:"at"`
	Link  string     `json:"link"`
	Check *deckRules `json:"check"`
	Last  bool       `json:"last"` // it has been tried for hours, so this try decides
}

// judgeDeck says whether a presentation matches ("followed"), does not but is accepted all the same ("wrong"), or
// could not be read yet ("unread"). Otherwise it is refused. If the round accepts what does not match, that goes for a
// PDF, a folder or any other file too, but never for a link that nobody else can open.
func (a *app) judgeDeck(ctx context.Context, k *deckRules, link string, most time.Duration) (state string, why []string, refused error) {
	state, why, err := a.checkDeck(ctx, k, link, most)
	if err == nil && len(why) == 0 {
		return state, nil, nil
	}
	code := codeOf(err)
	if err == nil && !k.Accept {
		return "", why, deckWrong(why)
	}
	if k.Accept && code == "deck_link" {
		if e := a.opens(ctx, link); e != nil {
			err, code = e, codeOf(e)
		}
	}
	if err != nil {
		p, ok := problems[code]
		if !ok {
			return "", nil, err
		}
		why = []string{p.message}
		if !k.Accept || code == "link_private" || code == "link_dead" {
			return "", why, err
		}
		switch {
		case code == "deck_link" && strings.Contains(link, "/folders/"):
			why = []string{"A folder was shared, so it was not compared with the template."}
		case code == "deck_large":
			why = []string{"The file is larger than 40 MB, so it was not compared with the template."}
		case code == "deck_heavy":
			why = []string{"The presentation has too much text or too many shapes, so it was not compared with the template."}
		default:
			why = []string{"The file is a PDF or another kind that cannot be compared with the template."}
		}
	}
	return "wrong", why, nil
}

// settle checks what a team sent and accepts or refuses it. If it cannot be checked now it stays waiting, but not for
// ever: a link that never answers would otherwise escape the deadline and hold up the results. The error says why it
// was refused.
func (a *app) settle(ctx context.Context, h heldDeck, most time.Duration) (status string, refused error) {
	var deck *string
	var why []string
	if h.Check != nil && h.Link != "" { // an admin may have turned the check off since
		var state string
		state, why, refused = a.judgeDeck(ctx, h.Check, h.Link, most)
		if state == "unread" && h.Last {
			why = []string{problems["deck_unread"].message}
			if state = "wrong"; !h.Check.Accept {
				refused = fail("deck_unread")
			}
		}
		switch {
		case state == "unread":
			return "waiting", nil
		case refused != nil && why == nil:
			return "", refused
		case refused == nil:
			deck = &state
		}
	}
	status, err := a.finish(ctx, h, deck, why)
	if err != nil {
		return "", err
	}
	return status, refused
}

// finish keeps what was found, even if the person has closed the page.
func (a *app) finish(ctx context.Context, h heldDeck, deck *string, why []string) (status string, err error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
	defer cancel()
	var list any
	if why != nil {
		list = why
	}
	out, err := a.one(ctx, "", `select app.finish_waiting($1, $2, $3, $4, $5::jsonb)`, h.Round, h.Team, h.At, deck, list)
	if err != nil {
		return "", err
	}
	var done struct{ Status string }
	json.Unmarshal(out, &done)
	return done.Status, nil
}

// full says whether every place for reading a presentation is taken, so that another would only wait.
func (a *app) full(link string) bool { return deckAddress(link) != "" && len(a.decks) == cap(a.decks) }

func (a *app) wakeWaiting() {
	select {
	case a.hurry <- struct{}{}:
	default: // it has been told already
	}
}

// queue is for a submission sent while the check is full. Its link is opened at once, and refused if a stranger cannot
// open it. Then it waits its turn for the template check, and the team does not have to.
func (a *app) queue(ctx context.Context, h heldDeck) (status string, err error) {
	if refused := a.opens(ctx, h.Link); refused != nil {
		if _, err := a.finish(ctx, h, nil, []string{problems[codeOf(refused)].message}); err != nil {
			return "", err
		}
		return "", refused
	}
	err = a.as(context.WithoutCancel(ctx), "", func(b *pgx.Batch) { b.Queue(`select app.queue_waiting($1, $2, $3)`, h.Round, h.Team, h.At) })
	if err != nil {
		return "", err
	}
	a.wakeWaiting()
	return "waiting", nil
}

// settleAll checks the ones it was given at the same time.
func (a *app) settleAll(ctx context.Context, out []byte) int {
	var list []heldDeck
	json.Unmarshal(out, &list)
	var wg sync.WaitGroup
	for _, h := range list {
		wg.Go(func() {
			if s, err := a.settle(ctx, h, 15*time.Second); s == "" && err != nil {
				slog.Error("a waiting presentation could not be settled", "error", err)
			}
		})
	}
	wg.Wait()
	return len(list)
}

// waiting works through the presentations that could not be checked when they were sent.
func (a *app) waiting(ctx context.Context) {
	for {
		out, err := a.one(ctx, "", `select app.claim_waiting(null, null, 32)`)
		if err == nil && a.settleAll(ctx, out) == 32 {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-a.hurry:
		case <-time.After(10 * time.Second):
		}
	}
}

// recheckMine and recheckRound do the same when somebody is looking, since a server that sleeps does nothing by itself.
func (a *app) recheckMine(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	out, err := a.one(r.Context(), p.ID, `select app.claim_mine($1)`, n)
	if err != nil {
		return err
	}
	return reply(w, map[string]int{"checked": a.settleAll(r.Context(), out)})
}

func (a *app) recheckRound(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	out, err := a.one(r.Context(), p.ID, `select app.claim_waiting($1, null, 32)`, n)
	if err != nil {
		return err
	}
	return reply(w, map[string]int{"checked": a.settleAll(r.Context(), out)})
}

func (a *app) deckRules(ctx context.Context, user string, n int) (*deckRules, error) {
	out, err := a.one(ctx, user, `select app.deck_check($1)`, n)
	if err != nil {
		return nil, err
	}
	var k *deckRules
	return k, json.Unmarshal(out, &k)
}

// tryDeck lets a team check its deck before submitting it.
func (a *app) tryDeck(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		Link string `json:"link"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	out, err := a.one(r.Context(), p.ID, `select app.check_deck_ready($1)`, n)
	if err != nil {
		return err
	}
	var k *deckRules
	if err := json.Unmarshal(out, &k); err != nil {
		return err
	}
	if k == nil || k.Field == "" {
		return fail("not_found")
	}
	if a.full(in.Link) { // the link at least can be checked now
		if err := a.opens(r.Context(), in.Link); err != nil {
			return err
		}
		return reply(w, map[string]any{"read": false, "busy": true, "problems": []string{}, "accept": k.Accept})
	}
	state, wrong, err := a.judgeDeck(r.Context(), k, in.Link, 18*time.Second)
	if err != nil && codeOf(err) != "deck_wrong" {
		return err
	}
	return reply(w, map[string]any{"read": state != "unread", "problems": append([]string{}, wrong...), "accept": k.Accept})
}

// headings lists a template's slides, for the admin to choose from.
func (a *app) headings(w http.ResponseWriter, r *http.Request, p who) error {
	deck, err := a.templateDeck(r.Context(), p.ID, r.PathValue("id"))
	if err != nil {
		return err
	}
	names := []string{}
	for _, s := range deck {
		if s.title != "" && !slices.Contains(names, s.title) {
			names = append(names, s.title)
		}
	}
	return reply(w, map[string]any{"slides": len(deck), "headings": names})
}

func (a *app) templateDeck(ctx context.Context, user, id string) ([]slideText, error) {
	var body []byte
	err := a.as(ctx, user, func(b *pgx.Batch) {
		b.Queue(`select app.file_body($1)`, id).QueryRow(func(row pgx.Row) error { return row.Scan(&body) })
	})
	if err != nil {
		return nil, err
	}
	deck, err := a.openDeck(ctx, body)
	if err != nil {
		return nil, fail("template_kind")
	}
	return deck, nil
}

func (a *app) saveDeckCheck(w http.ResponseWriter, r *http.Request, p who) error {
	n, err := roundIn(r)
	if err != nil {
		return err
	}
	var in struct {
		On       bool     `json:"on"`
		Template string   `json:"template_id"`
		Headings []string `json:"headings"`
		Most     int      `json:"most"`
		Accept   bool     `json:"accept"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if !in.On {
		if err := a.ask(w, r, p, `select app.save_deck_check($1, null)`, n); err != nil {
			return err
		}
		a.wakeWaiting()
		return nil
	}
	deck, err := a.templateDeck(r.Context(), p.ID, in.Template)
	if err != nil {
		return err
	}
	if len(in.Headings) == 0 {
		return fail("bad_content")
	}
	k := deckRules{Most: in.Most, Accept: in.Accept}
	for _, h := range in.Headings {
		h = strings.Join(strings.Fields(h), " ")
		if plain(h) == "" || len(h) > 400 {
			return fail("bad_content")
		}
		s := deckSlide{Name: h}
		matched := false
		for _, t := range deck {
			// A slide that is nothing but its heading has no blank text to compare with.
			if heading(t.title) == heading(h) {
				s.Blank = plain(t.all)
				matched = true
				break
			}
		}
		if !matched {
			return fail("bad_content")
		}
		k.Slides = append(k.Slides, s)
	}
	return a.ask(w, r, p, `select app.save_deck_check($1, $2)`, n, k)
}
