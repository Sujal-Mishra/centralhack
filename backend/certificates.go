package main

import (
	"archive/zip"
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"image"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"codeberg.org/go-pdf/fpdf"
	"github.com/jackc/pgx/v5"
)

// The certificate fonts, all under the SIL Open Font License, and the built-in backgrounds.
//
//go:embed fonts/*.ttf art/*.jpg
var art embed.FS

type field struct {
	Field     string  `json:"field"`
	Text      string  `json:"text"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	W         float64 `json:"w"`
	Size      float64 `json:"size"`
	Font      string  `json:"font"`
	Bold      bool    `json:"bold"`
	Italic    bool    `json:"italic"`
	Underline bool    `json:"underline"`
	Color     string  `json:"color"`
	Align     string  `json:"align"`
}

type earned struct {
	ID   string         `json:"id"`
	Kind string         `json:"kind"`
	Data map[string]any `json:"data"`
}

func (a *app) certificates(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'fields', fields, 'background_id', background_id, 'released_at', released_at) order by kind), '[]') from app.certificates`)
}

func (a *app) saveCertificate(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct {
		Background *string `json:"background_id"`
		Fields     []field `json:"fields"`
	}
	if err := read(r, &in); err != nil {
		return err
	}
	if in.Background != nil && !uuid.MatchString(*in.Background) {
		return fail("bad_design")
	}
	return a.ask(w, r, p, `select app.save_certificate($1, $2, $3)`, r.PathValue("kind"), in.Background, in.Fields)
}

func (a *app) releaseCertificate(w http.ResponseWriter, r *http.Request, p who) error {
	yes, err := released(r)
	if err != nil {
		return err
	}
	return a.ask(w, r, p, `select app.release_certificate($1, $2)`, r.PathValue("kind"), yes)
}

func (a *app) myCertificates(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.my_certificates()`)
}

type design struct {
	fields     []field
	background []byte
}

func (a *app) design(r *http.Request, p who, kind string) (d design, err error) {
	var raw []byte
	err = a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		b.Queue(`select fields, background from app.certificate_design($1)`, kind).QueryRow(func(row pgx.Row) error { return row.Scan(&raw, &d.background) })
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return d, fail("not_found")
	}
	if err != nil {
		return d, err
	}
	if d.background == nil {
		if d.background, err = art.ReadFile("art/" + kind + ".jpg"); err != nil {
			return d, err
		}
	}
	return d, json.Unmarshal(raw, &d.fields)
}

// background and font give the designer exactly what the PDF is made with.
func (a *app) background(w http.ResponseWriter, r *http.Request, p who) error {
	d, err := a.design(r, p, r.PathValue("kind"))
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Write(d.background)
	return nil
}

func (a *app) font(w http.ResponseWriter, r *http.Request, _ who) error {
	b, err := art.ReadFile("fonts/" + r.PathValue("font") + ".ttf")
	if err != nil {
		return fail("not_found")
	}
	w.Header().Set("Content-Type", "font/ttf")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Write(b)
	return nil
}

func (a *app) sampleCertificate(w http.ResponseWriter, r *http.Request, p who) error {
	kind := r.PathValue("kind")
	return a.pdf(w, r, p, earned{Kind: kind, Data: map[string]any{"name": "Participant Name", "reg_no": "24BCE1234", "team": "TEAM NAME", "track": "Track name", "statement": "Problem statement", "title": "Winner", "rank": 1.0}}, "sample-"+kind)
}

func (a *app) myCertificate(w http.ResponseWriter, r *http.Request, p who) error {
	raw, err := a.one(r.Context(), p.ID, `select app.my_certificates()`)
	if err != nil {
		return err
	}
	var list []earned
	if err := json.Unmarshal(raw, &list); err != nil {
		return err
	}
	for _, c := range list {
		if c.ID == r.PathValue("id") {
			return a.pdf(w, r, p, c, c.Kind+"-certificate")
		}
	}
	return fail("not_found")
}

func (a *app) pdf(w http.ResponseWriter, r *http.Request, p who, c earned, name string) error {
	d, err := a.design(r, p, c.Kind)
	if err != nil {
		return err
	}
	b, err := a.draw(r.Context(), d, c.Data)
	if err != nil {
		return err
	}
	return download(w, "yantra-2027-"+name+".pdf", "pdf", b)
}

// draw waits its turn, since drawing uses the processor and a rush after release must not slow everyone.
func (a *app) draw(ctx context.Context, d design, people ...map[string]any) ([]byte, error) {
	select {
	case a.heavy <- struct{}{}:
		defer func() { <-a.heavy }()
	case <-ctx.Done():
		return nil, fail("slow_down")
	}
	return drawCertificates(d, people)
}

// ---- every certificate, for admins

type holder struct {
	ID     string         `json:"id"`
	Team   string         `json:"team"`
	Person string         `json:"name"`
	Data   map[string]any `json:"-"`
}

func (a *app) holders(r *http.Request, p who, what string) (list []holder, err error) {
	kind := r.PathValue("kind")
	if kind != "participation" && kind != "winner" {
		return nil, fail("not_found")
	}
	list = []holder{}
	err = a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		all(b.Queue(`select id, team, person, data from app.certificate_people($1)`, kind), &list, pgx.RowToStructByPos[holder])
		if what != "" {
			b.Queue(`select app.log_export($1)`, kind+" certificates, "+what)
		}
	})
	return list, err
}

func (a *app) certificateHolders(w http.ResponseWriter, r *http.Request, p who) error {
	list, err := a.holders(r, p, "")
	if err != nil {
		return err
	}
	return reply(w, list)
}

func (a *app) holderCertificate(w http.ResponseWriter, r *http.Request, p who) error {
	list, err := a.holders(r, p, "one person")
	if err != nil {
		return err
	}
	for _, h := range list {
		if h.ID == r.PathValue("id") {
			return a.pdf(w, r, p, earned{Kind: r.PathValue("kind"), Data: h.Data}, r.PathValue("kind")+"-"+strings.ReplaceAll(h.file(), " ", "-"))
		}
	}
	return fail("not_found")
}

// file is a name that is safe on every kind of computer.
func (h holder) file() string {
	reg, _ := h.Data["reg_no"].(string)
	clean := strings.Map(func(c rune) rune {
		if c < 128 && (unicode.IsLetter(c) || unicode.IsDigit(c)) || c == ' ' || c == '-' {
			return c
		}
		return -1
	}, h.Team+" - "+h.Person+" "+reg)
	return strings.Join(strings.Fields(clean), " ")
}

// packSize keeps one download to a size that any connection and server can finish.
const packSize = 200

// certificatePack sends 200 people's certificates at a time, as one PDF for printing or a ZIP with a PDF for each.
func (a *app) certificatePack(w http.ResponseWriter, r *http.Request, p who) error {
	pack, kind := r.PathValue("pack"), r.PathValue("kind")
	part, err := strconv.Atoi(r.URL.Query().Get("part"))
	if err != nil || part < 1 || part > 1000 || pack != "merged" && pack != "zip" {
		return fail("not_found")
	}
	list, err := a.holders(r, p, pack+" part "+strconv.Itoa(part))
	if err != nil {
		return err
	}
	from := (part - 1) * packSize
	if from >= len(list) {
		return fail("not_found")
	}
	list = list[from:min(from+packSize, len(list))]
	d, err := a.design(r, p, kind)
	if err != nil {
		return err
	}
	name := "yantra-2027-" + kind + "-certificates-" + strconv.Itoa(part)
	if pack == "merged" {
		people := make([]map[string]any, len(list))
		for i, h := range list {
			people[i] = h.Data
		}
		b, err := a.draw(r.Context(), d, people...)
		if err != nil {
			return err
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", `attachment; filename="`+name+`.pdf"`)
		for len(b) > 0 { // in pieces, since Vercel limits the size of an answer sent whole
			n := min(len(b), 1<<20)
			if _, err := w.Write(b[:n]); err != nil {
				panic(http.ErrAbortHandler)
			}
			http.NewResponseController(w).Flush()
			b = b[n:]
		}
		return nil
	}
	first, err := a.draw(r.Context(), d, list[0].Data) // so that a broken design is still an ordinary error
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`.zip"`)
	out, used := zip.NewWriter(w), map[string]int{}
	for i, h := range list {
		b := first
		if i > 0 {
			if b, err = a.draw(r.Context(), d, h.Data); err != nil {
				panic(http.ErrAbortHandler) // cuts the download off, so half a ZIP never looks like a whole one
			}
		}
		file := h.file()
		if used[strings.ToLower(file)]++; used[strings.ToLower(file)] > 1 {
			file += " " + strconv.Itoa(used[strings.ToLower(file)])
		}
		f, err := out.CreateHeader(&zip.FileHeader{Name: file + ".pdf", Method: zip.Store, Modified: time.Now()})
		if err == nil {
			_, err = f.Write(b)
		}
		if err == nil {
			err = out.Flush()
		}
		if err != nil {
			panic(http.ErrAbortHandler)
		}
		http.NewResponseController(w).Flush()
	}
	if out.Close() != nil {
		panic(http.ErrAbortHandler)
	}
	return nil
}

// drawCertificates makes one PDF with a page for each person. The background and fonts are stored in it once.
func drawCertificates(d design, people []map[string]any) ([]byte, error) {
	size, _, err := image.DecodeConfig(bytes.NewReader(d.background))
	if err != nil {
		return nil, err
	}
	const width = 297.0
	height := width * float64(size.Height) / float64(size.Width)
	f := fpdf.NewCustom(&fpdf.InitType{UnitStr: "mm", Size: fpdf.SizeType{Wd: width, Ht: height}})
	f.SetMargins(0, 0, 0)
	f.SetAutoPageBreak(false, 0)
	f.SetTitle("Yantra Central Hack 2027", true)
	opt := fpdf.ImageOptions{ImageType: "JPG"}
	f.RegisterImageOptionsReader("background", opt, bytes.NewReader(d.background))
	loaded := map[string]bool{}
	for _, data := range people {
		f.AddPage()
		f.ImageOptions("background", 0, 0, width, height, false, opt, 0, "")
		for _, x := range d.fields {
			text := x.Text
			if x.Field != "text" {
				switch v := data[x.Field].(type) {
				case string:
					text = v
				case float64:
					text = strconv.Itoa(int(v))
				}
			}
			if text = strings.TrimSpace(text); text == "" {
				continue
			}
			style := x.Font + "-r"
			if x.Font != "greatvibes" { // a script font with one style
				if x.Bold {
					style += "b"
				}
				if x.Italic {
					style += "i"
				}
			}
			if !loaded[style] {
				b, err := art.ReadFile("fonts/" + style + ".ttf")
				if err != nil {
					return nil, err
				}
				f.AddUTF8FontFromBytes(style, "", b)
				loaded[style] = true
			}
			line := ""
			if x.Underline {
				line = "U"
			}
			mm := x.Size / 100 * height
			room := x.W / 100 * width
			f.SetFont(style, line, mm*72/25.4)
			if long := f.GetStringWidth(text); long > room { // a long name gets smaller letters, never a second line
				mm *= room / long
				f.SetFontSize(mm * 72 / 25.4)
			}
			left := x.X/100*width - room/2
			if spare := room - f.GetStringWidth(text); x.Align == "center" {
				left += spare / 2
			} else if x.Align == "right" {
				left += spare
			}
			m := f.GetFontDesc(style, "")
			c, _ := strconv.ParseUint(strings.TrimPrefix(x.Color, "#"), 16, 32)
			f.SetTextColor(int(c>>16), int(c>>8&255), int(c&255))
			f.Text(left, x.Y/100*height+float64(m.Ascent+m.Descent)/2000*mm, text)
		}
	}
	var out bytes.Buffer
	if err := f.Output(&out); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
