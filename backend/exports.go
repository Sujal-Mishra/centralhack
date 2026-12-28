package main

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"
)

// ---- Excel. Text is always written as text, never as a formula, so nothing a participant typed can run.

type column struct{ Key, Label, Name string }

type table struct {
	sheet string
	heads []string
	sql   string // its last column is JSON when `more` is set, spread over one column for each entry
	args  []any
	more  []column
	links bool // `more` holds links, shown as the word View
}

type roundInfo struct {
	N        int
	Name     string
	Fields   []column
	Criteria []column
}

func registrations() table {
	return table{sheet: "Registrations", heads: []string{"Name", "Email", "Phone", "Reg. no.", "Team name", "Team lead name"}, sql: `select app.clean(u.name), u.email, u.phone, u.reg_no, t.name, app.clean(l.name)
		from app.users u left join app.members m on m.user_id = u.id left join app.teams t on t.id = m.team_id left join app.users l on l.id = t.lead_id where u.role = 'participant' order by t.name nulls last, u.id <> t.lead_id, u.name`}
}

func winnersTable() table {
	return table{sheet: "Winners", heads: []string{"Award", "Rank", "Title", "Team name", "Name", "Email", "Phone", "Reg. no.", "Team lead name"}, sql: `select coalesce(k.name, 'Overall'), w.rank, w.title, t.name, app.clean(u.name), u.email, u.phone, u.reg_no, app.clean(l.name)
		from app.winners w join app.teams t on t.id = w.team_id join app.users l on l.id = t.lead_id join app.members m on m.team_id = t.id join app.users u on u.id = m.user_id left join app.tracks k on k.id = w.track_id order by k.position nulls first, w.rank, u.id <> t.lead_id, u.name`}
}

// Hardware teams asked for: one row for each product, then what is needed of each in all.
func hardware() table {
	return table{sheet: "Hardware", heads: []string{"Team name", "Track", "Problem statement", "Product", "Quantity", "Team lead name", "Email", "Phone", "Last changed (IST)"}, sql: `select t.name, k.name, s.code || ' ' || s.title, i->>'name', (i->>'quantity')::int, app.clean(l.name), l.email, l.phone, to_char(h.at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
		from app.hardware h join app.teams t on t.id = h.team_id join app.users l on l.id = t.lead_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id cross join jsonb_array_elements(h.items) with ordinality x(i, n) where t.deleted_at is null order by t.name, x.n`}
}

func hardwareTotals() table {
	return table{sheet: "Hardware totals", heads: []string{"Product", "Quantity", "Teams"}, sql: `select i->>'name', sum((i->>'quantity')::int), count(*) from app.hardware h join app.teams t on t.id = h.team_id cross join jsonb_array_elements(h.items) i where t.deleted_at is null group by 1 order by 1`}
}

func (r roundInfo) title(what string) string { return fmt.Sprintf("Round %d %s", r.N, what) }

func (r roundInfo) submissions() table {
	return table{sheet: r.title("teams"), heads: []string{"Team name", "Track", "Problem statement", "Team lead name", "Members", "Result", "Submitted (IST)", "Template check", "Description"}, more: r.Fields, links: true, args: []any{r.N},
		sql: `select t.name, k.name, s.code || ' ' || s.title, app.clean(l.name), (select count(*) from app.members m where m.team_id = t.id), case e.state when 'active' then 'In progress' when 'qualified' then 'Qualified' when 'not_qualified' then 'Not qualified' else 'Disqualified' end,
		to_char(b.at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), case when w.at is not null then case when w.problems is null then 'Waiting to be checked' else 'Does not match, not accepted' end when b.deck = 'followed' then 'Matches' when b.deck = 'wrong' then 'Does not match' when b.deck = 'unread' then 'Not checked' end, b.description, b.links from app.entries e join app.teams t on t.id = e.team_id join app.users l on l.id = t.lead_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id
		left join app.submissions b on b.team_id = t.id and b.round_n = e.round_n left join app.waiting w on w.team_id = t.id and w.round_n = e.round_n where e.round_n = $1 and t.deleted_at is null order by t.name`}
}

func (r roundInfo) scores() table {
	return table{sheet: r.title("scores"), heads: []string{"Team name", "Track", "Panel", "Judge", "Team average", "Judge's total", "Corrected", "Comment"}, more: r.Criteria, args: []any{r.N},
		sql: `select t.name, k.name, p.name, coalesce(nullif(u.name, ''), u.email), (avg(c.total) over (partition by t.id))::float8, c.total::float8, case when jsonb_array_length(c.earlier) > 0 then 'Yes' end, c.comment, c.marks
		from app.scores c join app.teams t on t.id = c.team_id join app.users u on u.id = c.judge_id join app.statements s on s.id = t.statement_id join app.tracks k on k.id = s.track_id left join app.allotments a on a.team_id = t.id and a.round_n = c.round_n left join app.panels p on p.id = a.panel_id
		where c.round_n = $1 and c.frozen_at is not null and t.deleted_at is null order by 5 desc, t.name, u.email`}
}

func (r roundInfo) qualifiers() table {
	return table{sheet: r.title("qualifiers"), heads: []string{"Team lead name", "Reg. no.", "Email", "Phone"}, args: []any{r.N},
		sql: `select app.clean(l.name), l.reg_no, l.email, l.phone from app.entries e join app.teams t on t.id = e.team_id join app.users l on l.id = t.lead_id where e.round_n = $1 and e.state = 'qualified' and t.deleted_at is null order by t.name`}
}

func (r roundInfo) attendance() table {
	return table{sheet: r.title("attendance"), heads: []string{"Panel", "Room", "Team name", "Name", "Reg. no.", "Signature"}, args: []any{r.N},
		sql: `select p.name, p.room, t.name, app.clean(u.name), u.reg_no, null::text from app.entries e join app.teams t on t.id = e.team_id join app.members m on m.team_id = t.id join app.users u on u.id = m.user_id
		left join app.allotments a on a.team_id = t.id and a.round_n = e.round_n left join app.panels p on p.id = a.panel_id where e.round_n = $1 and e.state <> 'disqualified' and t.deleted_at is null order by p.name nulls last, a.position, t.name, u.id <> t.lead_id, u.name`}
}

func (a *app) export(w http.ResponseWriter, r *http.Request, p who) error {
	what, ctx := r.PathValue("what"), r.Context()
	select { // a big workbook takes memory, so only a few are made at once
	case a.heavy <- struct{}{}:
		defer func() { <-a.heavy }()
	case <-ctx.Done():
		return fail("slow_down")
	}
	var rounds []roundInfo
	err := a.as(ctx, p.ID, func(b *pgx.Batch) {
		all(b.Queue(`select r.n, r.name, r.fields, coalesce(q.criteria, '[]') as criteria from app.rounds r left join app.rubrics q on q.round_n = r.n order by r.n`), &rounds, pgx.RowToStructByName[roundInfo])
	})
	if err != nil {
		return err
	}
	list, name := []table{}, what
	switch what {
	case "registrations":
		list = append(list, registrations())
	case "winners":
		list = append(list, winnersTable())
	case "hardware":
		list = append(list, hardware(), hardwareTotals())
	case "all":
		list = append(list, registrations())
		for _, x := range rounds {
			list = append(list, x.submissions(), x.scores(), x.qualifiers(), x.attendance())
		}
		list = append(list, winnersTable(), hardware(), hardwareTotals())
	case "teams", "scores", "qualifiers", "attendance":
		n, err := strconv.Atoi(r.URL.Query().Get("round"))
		if err != nil || n < 0 || n >= len(rounds) {
			return fail("not_found")
		}
		x := rounds[n]
		name = fmt.Sprintf("round-%d-%s", n, what)
		list = append(list, map[string]func() table{"teams": x.submissions, "scores": x.scores, "qualifiers": x.qualifiers, "attendance": x.attendance}[what]())
	default:
		return fail("not_found")
	}
	out, err := a.workbook(ctx, p, name, list)
	if err != nil {
		return err
	}
	return download(w, "yantra-2027-"+name+".xlsx", "xlsx", out)
}

func (a *app) workbook(ctx context.Context, p who, name string, list []table) ([]byte, error) {
	rows := make([][][]any, len(list))
	err := a.as(ctx, p.ID, func(b *pgx.Batch) {
		b.Queue(`select app.log_export($1)`, name)
		for i, t := range list {
			all(b.Queue(t.sql, t.args...), &rows[i], func(row pgx.CollectableRow) ([]any, error) { return row.Values() })
		}
	})
	if err != nil {
		return nil, err
	}
	f := excelize.NewFile()
	defer f.Close()
	head, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true, Color: "FFFFFF"}, Fill: excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"1B2536"}}, Alignment: &excelize.Alignment{Vertical: "center"}})
	link, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Color: "1D4ED8", Underline: "single"}})
	for i, t := range list {
		if i == 0 {
			f.SetSheetName("Sheet1", t.sheet)
		} else if _, err := f.NewSheet(t.sheet); err != nil {
			return nil, err
		}
		heads := append([]string{}, t.heads...)
		for _, c := range t.more {
			heads = append(heads, c.Label+c.Name)
		}
		widths := make([]int, len(heads))
		put := func(col, row int, v any) error {
			cell, err := excelize.CoordinatesToCellName(col+1, row)
			if err != nil || v == nil {
				return err
			}
			widths[col] = max(widths[col], min(len(fmt.Sprint(v))+3, 60))
			if s, ok := v.(string); ok {
				return f.SetCellStr(t.sheet, cell, s) // SetCellStr never makes a formula
			}
			return f.SetCellValue(t.sheet, cell, v)
		}
		for c, h := range heads {
			if err := put(c, 1, h); err != nil {
				return nil, err
			}
		}
		for n, values := range rows[i] {
			fixed := values
			if t.more != nil {
				fixed = values[:len(values)-1]
				extra, _ := values[len(values)-1].(map[string]any)
				for c, m := range t.more {
					v, there := extra[m.Key]
					if !there {
						continue
					}
					if !t.links {
						if err := put(len(fixed)+c, n+2, v); err != nil {
							return nil, err
						}
						continue
					}
					cell, _ := excelize.CoordinatesToCellName(len(fixed)+c+1, n+2)
					f.SetCellStr(t.sheet, cell, "View")
					if err := f.SetCellHyperLink(t.sheet, cell, fmt.Sprint(v), "External"); err != nil {
						return nil, err
					}
					f.SetCellStyle(t.sheet, cell, cell, link)
				}
			}
			for c, v := range fixed {
				if err := put(c, n+2, v); err != nil {
					return nil, err
				}
			}
		}
		last, _ := excelize.ColumnNumberToName(len(heads))
		for c, width := range widths {
			col, _ := excelize.ColumnNumberToName(c + 1)
			f.SetColWidth(t.sheet, col, col, float64(max(width, 12)))
		}
		f.SetCellStyle(t.sheet, "A1", last+"1", head)
		f.SetRowHeight(t.sheet, 1, 22)
		f.SetPanes(t.sheet, &excelize.Panes{Freeze: true, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"})
		f.AutoFilter(t.sheet, fmt.Sprintf("A1:%s%d", last, len(rows[i])+1), nil)
	}
	b, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}
