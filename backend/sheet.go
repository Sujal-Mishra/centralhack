package main

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

// Tracks and problem statements in one Excel file: a template to fill in, what is on the site now, and reading it back.

const (
	maxSheet     = 2 << 20
	maxSheetRows = 500
	maxSheetXML  = 24 << 20 // unpacked
	maxSheetText = 16 << 20 // in all cells together. 500 full rows need about 9 MB in scripts that take three bytes a letter
	maxSheetTags = 500_000
	sheetPath    = "/api/admin/statements/sheet"
	sheetName    = "Problem statements"
)

// The columns, in the order the template has them. A file may have them in any order.
var sheetHeads = []struct {
	name  string
	width float64
}{{"Track", 26}, {"Title", 40}, {"Full statement", 80}, {"Show on site", 14}, {"Requires hardware", 20}, {"Track description", 40}, {"Code", 12}}

const (
	colTrack = iota
	colTitle
	colBody
	colShow
	colHardware
	colAbout
	colCode
)

// statementSheet gives the empty template, or with ?now=1 the same file filled with what is on the site.
func (a *app) statementSheet(w http.ResponseWriter, r *http.Request, p who) error {
	c, err := a.contentFor(r.Context(), p.ID)
	if err != nil {
		return err
	}
	now := r.URL.Query().Get("now") == "1"
	f := excelize.NewFile()
	defer f.Close()
	head, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true, Color: "FFFFFF"}, Fill: excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"1B2536"}}, Alignment: &excelize.Alignment{Vertical: "center"}})
	text, _ := f.NewStyle(&excelize.Style{NumFmt: 49, Alignment: &excelize.Alignment{Vertical: "top", WrapText: true}}) // 49 is plain text
	bold, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	f.SetSheetName("Sheet1", sheetName)
	row := func(sheet string, n int, values ...string) {
		for i, v := range values {
			cell, _ := excelize.CoordinatesToCellName(i+1, n)
			f.SetCellStr(sheet, cell, v) // SetCellStr never makes a formula
		}
	}
	heads := func(sheet string, n int) {
		for i, h := range sheetHeads {
			cell, _ := excelize.CoordinatesToCellName(i+1, n)
			f.SetCellStr(sheet, cell, h.name)
			col, _ := excelize.ColumnNumberToName(i + 1)
			f.SetColWidth(sheet, col, col, h.width)
			f.SetCellStyle(sheet, cell, cell, head)
		}
	}
	f.SetCellStyle(sheetName, "A2", fmt.Sprintf("G%d", maxSheetRows+1), text)
	heads(sheetName, 1)
	f.SetRowHeight(sheetName, 1, 22)
	f.SetPanes(sheetName, &excelize.Panes{Freeze: true, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"})
	yes := map[bool]string{true: "Yes", false: "No"}
	if now {
		tracks := map[string]track{}
		for _, t := range c.Tracks {
			tracks[t.ID] = t
		}
		for i, s := range c.Statements {
			t := tracks[s.TrackID]
			row(sheetName, i+2, t.Name, s.Title, s.Body, yes[s.Published], yes[s.Hardware], t.Summary, s.Code)
		}
	}

	f.NewSheet("Tracks now")
	row("Tracks now", 1, "Track", "Description", "On the site")
	for i, t := range c.Tracks {
		row("Tracks now", i+2, t.Name, t.Summary, yes[t.Published])
	}
	f.SetCellStyle("Tracks now", "A1", "C1", head)
	f.SetColWidth("Tracks now", "A", "A", 30)
	f.SetColWidth("Tracks now", "B", "B", 60)
	f.SetColWidth("Tracks now", "C", "C", 14)

	last := maxSheetRows + 1
	if len(c.Tracks) > 0 {
		pick := excelize.NewDataValidation(true)
		pick.SetSqref(fmt.Sprintf("A2:A%d", last))
		pick.SetSqrefDropList(fmt.Sprintf("'Tracks now'!$A$2:$A$%d", len(c.Tracks)+1))
		pick.ShowErrorMessage = false // a new track may be typed in
		f.AddDataValidation(sheetName, pick)
	}
	show := excelize.NewDataValidation(true)
	show.SetSqref(fmt.Sprintf("D2:E%d", last))
	show.SetDropList([]string{"Yes", "No"})
	f.AddDataValidation(sheetName, show)

	const help = "How to fill it"
	f.NewSheet(help)
	for i, line := range []string{
		"How to fill it",
		"Write one problem statement in each row of the first sheet. Keep the headings as they are.",
		"Track: choose one from the list, or type a new name. A new track is made for you. Up to 60 characters.",
		"Title: up to 160 characters.",
		"Full statement: up to 6,000 characters. For a new line inside a cell, press Alt and Enter (on a Mac, Option and Enter).",
		"Show on site: Yes or No. Left empty, a new one stays a draft and one already on the site stays as it is.",
		"Requires hardware: Yes or No. With Yes, teams that qualify Round 0 can ask for the hardware they need. Left empty, it is No for a new one.",
		"Track description: optional. Fill it in once for each track. Up to 400 characters.",
		"Code: leave it empty for a new problem statement; it gets one by itself, such as AI-01. In a file with what is on the site, do not change it: it says which one to change.",
		"Nothing is ever deleted by sending a file. You see every change before it is saved.",
		"",
		"Example (nothing on this sheet is read):",
	} {
		row(help, i+1, line)
	}
	f.SetCellStyle(help, "A1", "A1", bold)
	f.SetCellStyle(help, "A12", "A12", bold)
	heads(help, 13)
	row(help, 14, "Artificial Intelligence", "SAMPLE: Reading old records", "SAMPLE: Build a tool that turns photos of handwritten records into text people can search.", "Yes", "No", "SAMPLE: Tools that learn from data.", "")
	f.SetCellStyle(help, "A14", "G14", text)

	b, err := f.WriteToBuffer()
	if err != nil {
		return err
	}
	return download(w, map[bool]string{true: "yantra-2027-problem-statements.xlsx", false: "yantra-2027-problem-statements-template.xlsx"}[now], "xlsx", b.Bytes())
}

type sheetTrack struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Summary   string `json:"summary"`
	Published bool   `json:"published"`
}

type sheetStatement struct {
	Row       int      `json:"row"`
	ID        string   `json:"id"`
	Track     string   `json:"track"`
	Code      string   `json:"code"` // empty for a new one, or one that moves to another track: the database gives it a code
	Title     string   `json:"title"`
	Body      string   `json:"body"`
	Published bool     `json:"published"`
	Hardware  bool     `json:"hardware"`
	What      string   `json:"what"`  // new, changed or same
	Moved     bool     `json:"moved"` // to another track, so its code changes
	Wrong     []string `json:"wrong"`
}

type sheetPlan struct {
	Tracks     []sheetTrack     `json:"tracks"` // new ones have no id
	Statements []sheetStatement `json:"statements"`
}

// readStatements shows what a filled-in file would change. With ?save=1 it is saved, if every row is right.
func (a *app) readStatements(w http.ResponseWriter, r *http.Request, p who) error {
	select { // opening a workbook takes memory, so only a few are read at once
	case a.heavy <- struct{}{}:
		defer func() { <-a.heavy }()
	case <-r.Context().Done():
		return fail("slow_down")
	}
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return fail("sheet_large")
	}
	rows, err := sheetRows(b)
	if err != nil {
		return err
	}
	c, err := a.contentFor(r.Context(), p.ID)
	if err != nil {
		return err
	}
	plan := planSheet(rows, c)
	if r.URL.Query().Get("save") != "1" {
		return reply(w, plan)
	}
	if slices.ContainsFunc(plan.Statements, func(s sheetStatement) bool { return len(s.Wrong) > 0 }) {
		return fail("sheet_rows")
	}
	plan.Statements = slices.DeleteFunc(plan.Statements, func(s sheetStatement) bool { return s.What == "same" })
	return a.change(w, r, p, `select app.save_sheet($1)`, plan)
}

type sheetRow struct {
	n     int
	cells [7]string
}

// weighSheet refuses a workbook that would take far more memory than its size suggests. A workbook keeps repeated text
// once and its cells point to it, but reading it makes a copy for every cell, so a tiny file can grow without end. This
// adds up what the cells would come to, before anything is copied.
func weighSheet(b []byte) error {
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return fail("sheet_kind")
	}
	left, tags := int64(maxSheetXML), 0
	shared, uses := []int64{}, map[int]int64{} // how long each shared text is, and how many cells point to it
	for _, part := range z.File {
		r, err := part.Open()
		if err != nil {
			return fail("sheet_kind")
		}
		in := &io.LimitedReader{R: r, N: left + 1}
		d, foreign := xml.NewDecoder(in), false
		d.CharsetReader = func(string, io.Reader) (io.Reader, error) { foreign = true; return nil, io.ErrUnexpectedEOF }
		depth, item, cell, inValue, value := 0, -1, 0, false, []byte(nil) // cell is how deep the cell is that points to a text
		for {
			token, err := d.RawToken()
			if err != nil { // the end, or not XML, such as a picture
				break
			}
			switch x := token.(type) {
			case xml.StartElement:
				if depth, tags = depth+1, tags+1; tags > maxSheetTags {
					r.Close()
					return fail("sheet_heavy")
				}
				if inValue { // the reader and this count could take such a number differently
					r.Close()
					return fail("sheet_kind")
				}
				switch x.Name.Local {
				case "si":
					if depth == 2 {
						if item++; item == len(shared) {
							shared = append(shared, 0)
						}
					}
				case "c":
					if cell == 0 && slices.ContainsFunc(x.Attr, func(a xml.Attr) bool { return a.Name.Local == "t" && a.Value == "s" }) {
						cell = depth
					}
				case "v":
					inValue, value = cell > 0, value[:0]
				}
			case xml.CharData:
				if item >= 0 { // over-counts a little when a workbook has two such lists, never under
					shared[item] += int64(len(x))
				}
				if inValue {
					if value = append(value, x...); len(value) > 32 {
						r.Close()
						return fail("sheet_kind")
					}
				}
			case xml.EndElement:
				if inValue {
					// The reader takes anything that is not a number for the first text, so it may not pass uncounted.
					n, err := strconv.Atoi(strings.TrimSpace(string(value)))
					if err != nil && len(value) > 0 {
						r.Close()
						return fail("sheet_kind")
					}
					if err == nil {
						uses[n]++
					}
					inValue = false
				}
				if depth == cell {
					cell = 0
				}
				depth--
			}
		}
		_, err = io.Copy(io.Discard, in)
		r.Close()
		if left = in.N - 1; left < 0 {
			return fail("sheet_heavy")
		}
		if err != nil || foreign {
			return fail("sheet_kind")
		}
	}
	total := int64(0)
	for n, times := range uses {
		if n >= 0 && n < len(shared) {
			if total += shared[n] * times; total > maxSheetText {
				return fail("sheet_heavy")
			}
		}
	}
	return nil
}

// sheetRows finds the sheet with our headings and reads it, never more than a small workbook's worth.
func sheetRows(b []byte) ([]sheetRow, error) {
	if err := weighSheet(b); err != nil {
		return nil, err
	}
	// RawCellValue, because a number format is one more text that every cell would copy.
	f, err := excelize.OpenReader(bytes.NewReader(b), excelize.Options{UnzipSizeLimit: maxSheetXML, UnzipXMLSizeLimit: maxSheetXML, RawCellValue: true})
	if err != nil {
		return nil, fail("sheet_kind")
	}
	defer f.Close()
	for _, sheet := range f.GetSheetList() {
		if sheet == "How to fill it" {
			continue
		}
		it, err := f.Rows(sheet)
		if err != nil {
			continue
		}
		out, found, err := readSheet(it)
		it.Close()
		if err != nil {
			return nil, err
		}
		if found && len(out) == 0 {
			return nil, fail("sheet_empty")
		}
		if found {
			return out, nil
		}
	}
	return nil, fail("sheet_heads")
}

func readSheet(it *excelize.Rows) (out []sheetRow, found bool, err error) {
	at := [7]int{}
	for n := 1; it.Next(); n++ {
		if n > maxSheetRows*4 { // room for gaps, but not for a sheet that says it has a million rows
			break
		}
		cells, err := it.Columns()
		if err != nil {
			return nil, false, fail("sheet_kind")
		}
		if !found {
			if n > 5 {
				return nil, false, nil
			}
			for i, h := range sheetHeads {
				at[i] = slices.IndexFunc(cells, func(c string) bool { return strings.EqualFold(oneLine(c), h.name) })
			}
			found = at[colTrack] >= 0 && at[colTitle] >= 0 && at[colBody] >= 0
			continue
		}
		x, any := sheetRow{n: n}, false
		for i := range at {
			if at[i] >= 0 && at[i] < len(cells) {
				x.cells[i] = oneLine(cells[at[i]])
				if i == colBody {
					x.cells[i] = tidy(cells[at[i]])
				}
				any = any || x.cells[i] != ""
			}
		}
		if !any {
			continue
		}
		if len(out) == maxSheetRows {
			return nil, true, fail("sheet_long")
		}
		out = append(out, x)
	}
	return out, found, nil
}

// tidy keeps line breaks but drops other control characters.
func tidy(s string) string {
	s = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u00a0", " ").Replace(s)
	return strings.TrimSpace(strings.Map(func(c rune) rune {
		if c != '\n' && c != '\t' && unicode.IsControl(c) || c == utf8.RuneError {
			return -1
		}
		return c
	}, s))
}

func oneLine(s string) string { return strings.Join(strings.Fields(tidy(s)), " ") }

// planSheet compares the rows with what is on the site. A row with a code changes that statement. A row without one
// changes the statement with the same track and title, if there is one, so sending a file twice never makes copies.
func planSheet(rows []sheetRow, c content) sheetPlan {
	plan := sheetPlan{Tracks: []sheetTrack{}, Statements: []sheetStatement{}}
	tracks, was := map[string]track{}, map[string]track{} // by name in small letters; by id
	for _, t := range c.Tracks {
		tracks[strings.ToLower(t.Name)], was[t.ID] = t, t
	}
	key := func(track, title string) string { return strings.ToLower(track) + "\x00" + strings.ToLower(title) }
	codes, titles := map[string]statement{}, map[string]statement{}
	for _, s := range c.Statements {
		codes[s.Code], titles[key(was[s.TrackID].Name, s.Title)] = s, s
	}
	about, shown, named, order := map[string]string{}, map[string]bool{}, map[string]string{}, []string{}
	usedID, usedKey := map[string]int{}, map[string]int{}
	for _, x := range rows {
		s := sheetStatement{Row: x.n, Track: x.cells[colTrack], Title: x.cells[colTitle], Body: x.cells[colBody], What: "new", Wrong: []string{}}
		wrong := func(format string, v ...any) { s.Wrong = append(s.Wrong, fmt.Sprintf(format, v...)) }
		long := func(what, v string, most int) {
			if n := utf8.RuneCountInString(v); n > most {
				wrong("%s has %d characters. The most is %d.", what, n, most)
			}
		}
		for _, need := range [][2]string{{"track", s.Track}, {"title", s.Title}, {"full statement", s.Body}} {
			if need[1] == "" {
				wrong("The %s is missing.", need[0])
			}
		}
		long("The track", s.Track, 60)
		long("The title", s.Title, 160)
		long("The full statement", s.Body, 6000)
		long("The track description", x.cells[colAbout], 400)
		tk := strings.ToLower(s.Track)
		if t, ok := tracks[tk]; ok {
			s.Track = t.Name
		} else if first, ok := named[tk]; ok {
			s.Track = first
		}

		var old statement
		var known bool
		if code := strings.ToUpper(x.cells[colCode]); code != "" {
			if old, known = codes[code]; !known {
				wrong("No problem statement has the code %.20s. Leave the code empty for a new one.", code)
			}
		} else {
			old, known = titles[key(s.Track, s.Title)]
		}
		if known {
			s.ID, s.Published, s.Hardware = old.ID, old.Published, old.Hardware
			s.Moved = was[old.TrackID].Name != s.Track
			if !s.Moved {
				s.Code = old.Code
			}
			if first := usedID[old.ID]; first > 0 {
				wrong("Row %d is the same problem statement.", first)
			} else {
				usedID[old.ID] = x.n
			}
		}
		for col, on := range map[int]*bool{colShow: &s.Published, colHardware: &s.Hardware} {
			switch strings.ToLower(x.cells[col]) {
			case "":
			case "yes", "y", "true", "1":
				*on = true
			case "no", "n", "false", "0":
				*on = false
			default:
				wrong("%s has to be Yes or No.", sheetHeads[col].name)
			}
		}
		if known {
			s.What = "changed"
			if !s.Moved && old.Title == s.Title && tidy(old.Body) == s.Body && old.Published == s.Published && old.Hardware == s.Hardware {
				s.What = "same"
			}
		}
		if s.Track != "" && s.Title != "" {
			k := key(s.Track, s.Title)
			if first := usedKey[k]; first > 0 && len(s.Wrong) == 0 && x.cells[colCode] == "" { // with its own code, it is clear which one is meant
				wrong("Row %d has the same track and title.", first)
			} else if first == 0 {
				usedKey[k] = x.n
			}
		}
		if s.Track != "" {
			if _, ok := named[tk]; !ok {
				named[tk] = s.Track
				order = append(order, tk)
			}
			if about[tk] == "" {
				about[tk] = x.cells[colAbout]
			}
			shown[tk] = shown[tk] || s.Published
		}
		plan.Statements = append(plan.Statements, s)
	}
	for _, tk := range order {
		t, ok := tracks[tk]
		if !ok { // a new track shows if any of its problem statements do
			plan.Tracks = append(plan.Tracks, sheetTrack{Name: named[tk], Summary: about[tk], Published: shown[tk]})
		} else if about[tk] != "" && about[tk] != oneLine(t.Summary) {
			plan.Tracks = append(plan.Tracks, sheetTrack{ID: t.ID, Name: t.Name, Summary: about[tk], Published: t.Published})
		}
	}
	return plan
}
