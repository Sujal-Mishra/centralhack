package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

func TestStatementSheet(t *testing.T) {
	chief, _ := login(t, "admin")
	student, _ := login(t, "participant")
	defer exec(t, `delete from app.tracks where name like 'Sheet %'`)
	defer exec(t, `delete from app.statements where track_id in (select id from app.tracks where name like 'Sheet %')`)
	want(t, call(chief, "POST", "/api/admin/content/tracks", `{"name":"Sheet Old","summary":"Kept","published":true}`), 200, "")
	send := func(c *http.Cookie, path, body string) *httptest.ResponseRecorder {
		return call(c, "POST", sheetPath+path, body, func(r *http.Request) { r.Header.Set("Content-Type", "application/octet-stream") })
	}
	book := func(rows ...[]any) string {
		f := excelize.NewFile()
		for i, x := range rows {
			f.SetSheetRow("Sheet1", fmt.Sprintf("A%d", i+1), &x)
		}
		b, _ := f.WriteToBuffer()
		return b.String()
	}
	type plan struct {
		Tracks     []sheetTrack
		Statements []sheetStatement
	}
	check := func(body string) (p plan) {
		t.Helper()
		w := send(chief, "", body)
		want(t, w, 200, "")
		json.Unmarshal(w.Body.Bytes(), &p)
		return
	}
	get := func(path string) string {
		w := call(chief, "GET", sheetPath+path, "")
		want(t, w, 200, "")
		return w.Body.String()
	}
	count := func() string {
		return value(t, `select count(*)::text from app.statements s join app.tracks k on k.id = s.track_id where k.name like 'Sheet %'`)
	}
	want(t, call(student, "GET", sheetPath, ""), 403, "forbidden")
	want(t, send(student, "?save=1", "x"), 403, "forbidden")

	// The template opens, lists the tracks there are, and is not taken for a filled one.
	blank := get("")
	f, err := excelize.OpenReader(strings.NewReader(blank))
	if err != nil {
		t.Fatal(err)
	}
	if v, _ := f.GetCellValue(sheetName, "A1"); v != "Track" {
		t.Errorf("the first column is %q", v)
	}
	if v, _ := f.GetCols("Tracks now"); !strings.Contains(strings.Join(v[0], "|"), "Sheet Old") {
		t.Errorf("tracks listed: %v", v)
	}
	want(t, send(chief, "", blank), 422, "sheet_empty")

	heads := []any{"Track", "Title", "Full statement", "Show on site", "Requires hardware", "Track description", "Code"}
	for _, x := range [][2]string{{"not a workbook", "sheet_kind"}, {book([]any{"Name", "Text"}), "sheet_heads"}, {strings.Repeat("x", maxSheet+1), "sheet_large"}} {
		if w := send(chief, "?save=1", x[0]); code(w) != x[1] {
			t.Errorf("%.10s: %s, want %s", x[0], w.Body, x[1])
		}
	}
	long := [][]any{heads}
	for i := range maxSheetRows + 1 {
		long = append(long, []any{"Sheet Old", fmt.Sprint("Title ", i), "b"})
	}
	want(t, send(chief, "", book(long...)), 422, "sheet_long")

	// Every kind of mistake is named, and one bad row keeps the whole file out.
	bad := book(heads, []any{"Sheet Old", "Good", "Body"}, []any{"", "No track", "Body"}, []any{"Sheet Old", strings.Repeat("x", 161), "Body"}, []any{"Sheet Old", "Maybe", "Body", "", "Maybe"},
		[]any{"sheet old", "GOOD", "Body"}, []any{"Sheet Old", "Unknown code", "Body", "Yes", "", "", "ZZ-99"})
	p := check(bad)
	for i, n := range []int{0, 1, 1, 1, 1, 1} {
		if len(p.Statements[i].Wrong) != n {
			t.Errorf("row %d: %v", p.Statements[i].Row, p.Statements[i].Wrong)
		}
	}
	want(t, send(chief, "?save=1", bad), 422, "sheet_rows")
	if count() != "0" {
		t.Error("a file with mistakes was saved")
	}

	// Rows with gaps, small letters and columns in another order. A look saves nothing; saving maps each one to its track.
	good := book([]any{"Title", "TRACK", "Full statement", "Show on site", "Track description"}, []any{"First", " sheet  OLD ", "Line one\nLine two", "yes"}, nil,
		[]any{"=1+1", "Sheet New", "Body", "No", "About new"}, []any{"Third", "Sheet New", "Body", "Yes"}, []any{"Fourth", "Sheet Quiet", "Body"})
	p = check(good)
	if len(p.Tracks) != 2 || len(p.Statements) != 4 || p.Statements[0].Track != "Sheet Old" || p.Statements[1].Row != 4 || !p.Tracks[0].Published || p.Tracks[1].Published || count() != "0" {
		t.Fatalf("the plan is %+v", p)
	}
	want(t, send(chief, "?save=1", good), 200, "")
	got := value(t, `select string_agg(k.name || '/' || s.code || '/' || s.title || '/' || s.published || '/' || k.published || '/' || k.summary, ', ' order by s.position) from app.statements s join app.tracks k on k.id = s.track_id where k.name like 'Sheet %'`)
	if got != "Sheet Old/SO-01/First/true/true/Kept, Sheet New/SN-01/=1+1/false/true/About new, Sheet New/SN-02/Third/true/true/About new, Sheet Quiet/SQ-01/Fourth/false/false/" {
		t.Errorf("saved %s", got)
	}
	if w := call(nil, "GET", "/api/content", "").Body.String(); !strings.Contains(w, "Third") || strings.Contains(w, "=1+1") || strings.Contains(w, "Fourth") {
		t.Error("visitors see the wrong ones")
	}

	// Sending it again makes no copies, and neither does sending back what is on the site.
	for _, again := range []string{good, get("?now=1")} {
		for _, s := range check(again).Statements {
			if s.What != "same" || len(s.Wrong) > 0 {
				t.Errorf("sent again: %+v", s)
			}
		}
		want(t, send(chief, "?save=1", again), 200, "")
	}
	if count() != "4" {
		t.Errorf("%s statements after sending it again", count())
	}
	// With its code, a statement can be renamed, or moved to another track, where it gets a new code.
	want(t, send(chief, "?save=1", book(heads, []any{"Sheet Old", "First, renamed", "New", "", "yes", "", "so-01"}, []any{"Sheet Old", "Third", "Body", "", "", "", "SN-02"})), 200, "")
	if got := value(t, `select string_agg(s.code || '/' || s.title || '/' || s.published || '/' || s.hardware, ', ' order by s.code) from app.statements s join app.tracks k on k.id = s.track_id where k.name = 'Sheet Old'`); got != "SO-01/First, renamed/true/true, SO-02/Third/true/false" {
		t.Errorf("after changing: %s", got)
	}
	if value(t, `select count(*)::text from app.audit_log where action = 'statements.added' and target in ('First', '=1+1', 'Third', 'Fourth')`) != "4" {
		t.Error("the log does not have each one")
	}
}

// A small file whose cells all point to one long text must be refused before it is copied into every cell.
func TestHeavySheet(t *testing.T) {
	pack := func(parts map[string]string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for name, body := range parts {
			w, _ := z.Create(name)
			w.Write([]byte(body))
		}
		z.Close()
		return b.Bytes()
	}
	const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
	heads := `<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>2</v></c><c r="C1" t="s"><v>3</v></c></row>`
	book := func(shared, rows string) []byte {
		return pack(map[string]string{
			"[Content_Types].xml":        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
			"_rels/.rels":                `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
			"xl/workbook.xml":            `<workbook ` + ns + ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="r1"/></sheets></workbook>`,
			"xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
			"xl/sharedStrings.xml":       `<sst ` + ns + `><x><si><t>hidden</t></si></x><si><t>` + shared + `</t></si><si><t>Track</t></si><si><t>Title</t></si><si><t>Full statement</t></si></sst>`,
			"xl/worksheets/sheet1.xml":   `<worksheet ` + ns + `><sheetData>` + heads + rows + `</sheetData></worksheet>`,
		})
	}
	cell := `<c t="s"><v>0</v></c>`
	rows := func(n int) string { return strings.Repeat(`<row>`+cell+cell+cell+`</row>`, n) }

	if got, err := sheetRows(book("Plain", rows(3))); err != nil || len(got) != 3 || got[0].cells[colBody] != "Plain" {
		t.Fatalf("an ordinary file: %v %v", got, err)
	}
	if got, err := sheetRows(book(strings.Repeat("क", 6000), `<row><c t="s"><v>1</v></c><c t="s"><v>2</v></c><c t="s"><v>0</v></c></row>`)); err != nil || len(got) != 1 {
		t.Fatalf("a full statement: %v", err)
	}
	full := excelize.NewFile()
	for i := range maxSheetRows + 1 {
		x := []any{"Track", fmt.Sprint("Title ", i), strings.Repeat("क", 5990) + fmt.Sprint(i)}
		if i == 0 {
			x = []any{"Track", "Title", "Full statement"}
		}
		full.SetSheetRow("Sheet1", fmt.Sprintf("A%d", i+1), &x)
	}
	b, _ := full.WriteToBuffer()
	if got, err := sheetRows(b.Bytes()); err != nil || len(got) != maxSheetRows {
		t.Fatalf("a file as full as it may be: %d rows, %v", len(got), err)
	}

	var before, after runtime.MemStats
	for name, x := range map[string][]byte{
		"many rows":     book(strings.Repeat("A", 10<<20), rows(25)),
		"one wide row":  book(strings.Repeat("A", 1<<20), `<row>`+strings.Repeat(cell, 5000)+`</row>`),
		"many cells":    book("x", `<row>`+strings.Repeat(`<c/>`, maxSheetTags+1)+`</row>`),
		"unpacks large": book(strings.Repeat("A", maxSheetXML+1), ""),
		// Cells whose number our count and the Excel reader could take differently.
		"not a number":   book(strings.Repeat("A", 10<<20), strings.Repeat(`<row>`+strings.Repeat(`<c t="s"><v>x</v></c>`, 3)+`</row>`, 25)),
		"after spaces":   book(strings.Repeat("A", 10<<20), strings.Repeat(`<row>`+strings.Repeat(`<c t="s"><v>`+strings.Repeat(" ", 40)+`0</v></c>`, 3)+`</row>`, 25)),
		"split in two":   book(strings.Repeat("A", 10<<20), strings.Repeat(`<row>`+strings.Repeat(`<c t="s"><v>0<b/></v></c>`, 3)+`</row>`, 25)),
		"cell in a cell": book(strings.Repeat("A", 10<<20), strings.Repeat(`<row>`+strings.Repeat(`<c t="s"><y:c xmlns:y="y"/><v>0</v></c>`, 3)+`</row>`, 25)),
		"no number":      book(strings.Repeat("A", 10<<20), strings.Repeat(`<row>`+strings.Repeat(`<c t="s"><v> </v></c>`, 3)+`</row>`, 25)),
	} {
		runtime.ReadMemStats(&before)
		_, err := sheetRows(x)
		runtime.ReadMemStats(&after)
		used := (after.TotalAlloc - before.TotalAlloc) >> 20
		t.Logf("%s: a %d KB file, %v, %d MB", name, len(x)>>10, err, used)
		if code := codeOf(err); code != "sheet_heavy" && code != "sheet_kind" || used > 200 {
			t.Errorf("%s: %v after %d MB", name, err, used)
		}
	}
	if _, err := sheetRows(pack(map[string]string{"xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="utf-16"?><worksheet/>`})); codeOf(err) != "sheet_kind" {
		t.Errorf("another alphabet: %v", err)
	}
}
