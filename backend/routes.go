package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// who is the signed-in person, or empty.
type who struct {
	ID      string    `json:"id"`
	Role    string    `json:"role"`
	Expires time.Time `json:"expires"`
}

// access says who may call an endpoint. The empty value lets nobody in, so forgetting it is safe.
type access struct {
	public bool
	roles  []string
}

var (
	anyone   = access{public: true}
	signedIn = access{roles: []string{"participant", "judge", "display", "admin"}}
	student  = access{roles: []string{"participant"}}
	judge    = access{roles: []string{"judge"}}
	admin    = access{roles: []string{"admin"}}
	marker   = access{roles: []string{"judge", "admin"}}
	screen   = access{roles: []string{"display", "admin"}}
	entrant  = access{roles: []string{"participant", "admin"}}
)

// Two endpoints need more than a moment: one receives files, one stays open.
const uploadPath, livePath = "/api/admin/files", "/api/live"

type route struct {
	method, path string
	access       access
	do           func(http.ResponseWriter, *http.Request, who) error
}

// routes is the complete list of endpoints. The access tests walk through it.
func (a *app) routes() []route {
	return append([]route{
		{"GET", "/api/health", anyone, a.health},
		{"GET", "/api/auth/options", anyone, a.signInOptions},
		{"GET", "/api/auth/google", anyone, a.googleStart},
		{"GET", "/api/auth/google/callback", anyone, a.googleCallback},
		{"POST", "/api/auth/sign-out", anyone, a.signOut},
		{"GET", "/api/me", anyone, a.me},
		{"PUT", "/api/me/profile", student, a.saveProfile},
		{"GET", "/api/content", anyone, a.publicContent},
		{"GET", "/api/admin/content", admin, a.adminContent},
		{"PUT", "/api/admin/event", admin, a.saveEvent},
		{"POST", "/api/admin/content/{kind}", admin, a.addItem},
		{"PUT", "/api/admin/content/{kind}/{id}", admin, a.saveItem},
		{"DELETE", "/api/admin/content/{kind}/{id}", admin, a.deleteItem},
		{"PUT", "/api/admin/order/{kind}", admin, a.orderItems},
		{"GET", sheetPath, admin, a.statementSheet},
		{"POST", sheetPath, admin, a.readStatements},
		{"GET", "/api/admin/people", admin, a.people},
		{"PUT", "/api/admin/people/role", admin, a.setRole},
		{"PUT", "/api/admin/people/{id}/blocked", admin, a.setBlocked},
		{"PUT", "/api/admin/people/{id}/details", admin, a.setDetails},
		{"GET", "/api/me/certificates", student, a.myCertificates},
		{"GET", "/api/me/certificates/{id}", student, a.myCertificate},
		{"GET", "/api/team", student, a.myTeam},
		{"POST", "/api/team", student, a.createTeam},
		{"POST", "/api/team/join", student, a.joinTeam},
		{"POST", "/api/team/leave", student, a.leaveTeam},
		{"POST", "/api/team/code", student, a.replaceCode},
		{"PUT", "/api/team/statement", student, a.changeStatement},
		{"DELETE", "/api/team/members/{id}", student, a.removeMember},
		{"PUT", "/api/team/rounds/{n}", student, a.submit},
		{"POST", "/api/team/rounds/{n}/check", student, a.tryDeck},
		{"POST", "/api/team/rounds/{n}/recheck", student, a.recheckMine},
		{"POST", "/api/admin/rounds/{n}/recheck", admin, a.recheckRound},
		{"GET", "/api/rounds/{n}/template", entrant, a.template},
		{"GET", "/api/judge", judge, a.judge},
		{"PUT", "/api/judge/score", judge, a.saveScore},
		{"PUT", "/api/score/correct", marker, a.correctScore},
		{"GET", livePath, screen, a.live},
		{"POST", uploadPath, admin, a.upload},
		{"GET", "/api/admin/rounds", admin, a.rounds},
		{"POST", "/api/admin/rounds", admin, a.addRound},
		{"PUT", "/api/admin/rounds/{n}", admin, a.saveRound},
		{"DELETE", "/api/admin/rounds/{n}", admin, a.removeRound},
		{"PUT", "/api/admin/rounds/{n}/check", admin, a.saveDeckCheck},
		{"GET", "/api/admin/files/{id}/headings", admin, a.headings},
		{"PUT", "/api/admin/rounds/{n}/rubric", admin, a.saveRubric},
		{"PUT", "/api/admin/rounds/{n}/marks", admin, a.marksOpen},
		{"POST", "/api/admin/rounds/{n}/publish", admin, a.publish},
		{"GET", "/api/admin/rounds/{n}/teams", admin, a.roundTeams},
		{"PUT", "/api/admin/rounds/{n}/qualified", admin, a.qualify},
		{"GET", "/api/admin/rounds/{n}/panels", admin, a.panels},
		{"POST", "/api/admin/rounds/{n}/panels", admin, a.addPanel},
		{"POST", "/api/admin/rounds/{n}/distribute", admin, a.distribute},
		{"PUT", "/api/admin/rounds/{n}/move", admin, a.moveTeam},
		{"PUT", "/api/admin/rounds/{n}/auto", admin, a.autoPanels},
		{"PUT", "/api/admin/rounds/{n}/apart", admin, a.unmatchedApart},
		{"PUT", "/api/admin/rounds/{n}/score", admin, a.enterScore},
		{"PUT", "/api/admin/rounds/{n}/freeze", admin, a.freezeFor},
		{"PUT", "/api/admin/panels/{id}", admin, a.savePanel},
		{"DELETE", "/api/admin/panels/{id}", admin, a.deletePanel},
		{"PUT", "/api/admin/rounds/{n}/note", admin, a.saveNote},
		{"GET", "/api/admin/rounds/{n}/progress", admin, a.progress},
		{"PUT", "/api/judge/freeze", judge, a.freezeMarks},
		{"POST", "/api/admin/teams", admin, a.addTeam},
		{"GET", "/api/admin/teams/{id}", admin, a.team},
		{"POST", "/api/admin/teams/{id}/delete", admin, a.deleteTeam},
		{"POST", "/api/admin/teams/{id}/restore", admin, a.restoreTeam},
		{"GET", "/api/admin/deleted-teams", admin, a.deletedTeams},
		{"PUT", "/api/team/hardware", student, a.saveHardware},
		{"GET", "/api/admin/hardware", admin, a.hardware},
		{"GET", "/api/admin/winners", admin, a.winners},
		{"PUT", "/api/admin/winners", admin, a.saveWinners},
		{"PUT", "/api/admin/winners/released", admin, a.releaseWinners},
		{"GET", "/api/admin/password", admin, a.vaultState},
		{"POST", "/api/admin/password", admin, a.setVault},
		{"PUT", "/api/admin/password", admin, a.resetPassword},
		{"POST", "/api/admin/password/code", admin, a.sendCode},
		{"GET", "/api/admin/certificates", admin, a.certificates},
		{"PUT", "/api/admin/certificates/{kind}", admin, a.saveCertificate},
		{"PUT", "/api/admin/certificates/{kind}/released", admin, a.releaseCertificate},
		{"GET", "/api/admin/certificates/{kind}/background", admin, a.background},
		{"GET", "/api/admin/certificates/{kind}/sample", admin, a.sampleCertificate},
		{"GET", "/api/admin/certificates/{kind}/people", admin, a.certificateHolders},
		{"GET", "/api/admin/certificates/{kind}/people/{id}", admin, a.holderCertificate},
		{"GET", packPath, admin, a.certificatePack},
		{"GET", "/api/admin/fonts/{font}", admin, a.font},
		{"GET", "/api/admin/export/{what}", admin, a.export},
		{"GET", "/api/admin/records/check", admin, a.checkRecords},
		{"GET", "/api/admin/log", admin, a.log},
		{"GET", "/api/admin/log/check", admin, a.checkLog},
	}, a.testRoutes()...)
}

const packPath = "/api/admin/certificates/{kind}/download/{pack}"

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	for _, r := range a.routes() {
		mux.HandleFunc(r.method+" "+r.path, a.guard(r))
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { sendError(w, r, fail("not_found")) })
	// Refuses changes sent from other websites, on top of SameSite cookies.
	origin := http.NewCrossOriginProtection()
	origin.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { sendError(w, r, fail("forbidden")) }))
	return recoverer(origin.Handler(mux))
}

func (a *app) guard(rt route) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &recorder{ResponseWriter: w, status: 200}
		h := rec.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		if err := a.enter(rec, r, rt); err != nil && !rec.wrote {
			sendError(rec, r, err)
		}
		// The route pattern, never the address: no emails, codes or search words reach the logs.
		if rt.path == "/api/health" {
			return
		}
		slog.Info("request", "method", rt.method, "route", rt.path, "status", rec.status, "ms", time.Since(start).Milliseconds())
	}
}

func (a *app) enter(w http.ResponseWriter, r *http.Request, rt route) error {
	ctx := r.Context()
	if rt.path != livePath {
		most := 20 * time.Second
		if rt.path == uploadPath || rt.path == packPath {
			most = 2 * time.Minute
			c := http.NewResponseController(w)
			c.SetReadDeadline(time.Now().Add(most))
			c.SetWriteDeadline(time.Now().Add(most + 10*time.Second))
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, most)
		defer cancel()
		r = r.WithContext(ctx)
	}
	if rt.path == "/api/health" { // not limited, so it must not reach the database, whatever cookie comes with it
		return rt.do(w, r, who{})
	}
	p, err := a.session(r)
	if err != nil {
		return err
	}
	// A whole campus can share one address, so this limit only stops floods, and only visitors who are not signed in
	// count towards it. People who are signed in are counted one by one below, so nobody else can use up their share.
	if ip := clientIP(r); p.ID == "" && !a.limit.allow(ctx, "ip:"+ip, 6000, time.Minute) {
		a.limit.markShared(ctx, "flood:"+ip, time.Minute)
		return fail("slow_down")
	}
	if !rt.access.public {
		if p.ID == "" {
			return fail("sign_in")
		}
		if !slices.Contains(rt.access.roles, p.Role) {
			return fail("forbidden")
		}
	}
	if p.ID != "" {
		kind, most := "read:", 300
		if r.Method != http.MethodGet {
			kind, most = "write:", 60
		}
		if !a.limit.allow(ctx, kind+p.ID, most, time.Minute) {
			return fail("slow_down")
		}
	}
	if r.Method != http.MethodGet {
		kind, most := "application/json", int64(64<<10)
		if rt.path == uploadPath {
			kind, most = "application/octet-stream", maxFile
		} else if rt.path == sheetPath {
			kind, most = "application/octet-stream", maxSheet
		} else if p.Role == "admin" {
			most = 256 << 10 // room for a list of every team
		}
		if t := r.Header.Get("Content-Type"); t != kind && !strings.HasPrefix(t, kind+";") {
			return fail("bad_request")
		}
		r.Body = http.MaxBytesReader(w, r.Body, most)
	}
	return rt.do(w, r, p)
}

// clientIP trusts X-Real-IP because only our own web server can reach this program, and it always sets it,
// falling back to RemoteAddr if a request arrives without the proxy header.
func clientIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("X-Real-IP")); ip != "" {
		if parsed := net.ParseIP(ip); parsed != nil {
			return parsed.String()
		}
		if host, _, err := net.SplitHostPort(ip); err == nil && host != "" {
			return host
		}
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

type recorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (r *recorder) WriteHeader(s int) {
	if !r.wrote {
		r.status = s
		r.wrote = true
	}
	r.ResponseWriter.WriteHeader(s)
}

func (r *recorder) Write(b []byte) (int, error) {
	r.wrote = true
	return r.ResponseWriter.Write(b)
}

func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &recorder{ResponseWriter: w, status: 200}
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				slog.Error("panic", "value", v)
				if !rec.wrote {
					sendError(rec, r, errors.New("panic"))
				}
			}
		}()
		next.ServeHTTP(rec, r)
	})
}

// ---- answers

type problem struct {
	status  int
	message string
}

// problems are the only error texts anyone outside sees. The keys also come from the database functions.
var problems = map[string]problem{
	"bad_request":      {400, "The request was not valid."},
	"sign_in":          {401, "Sign in to continue."},
	"forbidden":        {403, "You do not have access to this."},
	"not_found":        {404, "Not found."},
	"slow_down":        {429, "Too many requests. Wait a minute and try again."},
	"not_vit":          {403, "Use your VIT Google account, ending in @vitstudent.ac.in or @vit.ac.in."},
	"staff_not_added":  {403, "This staff account has not been added yet. Ask an admin to add it."},
	"blocked":          {403, "This account has been blocked. Contact the organisers."},
	"account_mismatch": {403, "This email is linked to a different Google account. Contact the organisers."},
	"google_failed":    {502, "Google sign-in did not finish. Try again."},
	"profile_locked":   {409, "Your details are locked now that Round 0 has opened. Ask an admin to correct them."},
	"bad_gender":       {422, "Choose an option for gender."},
	"bad_name":         {422, "Enter the name with the letters A to Z only. Spaces, dots, hyphens and apostrophes are fine."},
	"bad_reg_no":       {422, "Enter the registration number in capitals, like 24BCE1234."},
	"bad_phone":        {422, "Enter an Indian mobile number: 10 digits starting with 6, 7, 8 or 9."},
	"hardware_closed":  {409, "Hardware can be asked for only when your problem statement needs it, and once your team has qualified Round 0."},
	"bad_hardware":     {422, "Each product needs a name of 2 to 80 characters and a quantity from 1 to 999. A list can have up to 30 products."},
	"hardware_twice":   {422, "Each product can be in the list only once. Change its quantity instead."},
	"reg_no_taken":     {409, "Another account already uses this registration number. Check it, or contact the organisers."},
	"bad_role":         {422, "Choose a role."},
	"staff_domain":     {422, "Only @vitstudent.ac.in accounts can be participants. To remove staff access, block the account."},
	"default_admin":    {409, "The default admin cannot be changed."},
	"bad_content":      {422, "Fill in every required field, keep within the length limits, and check that the end is after the start."},
	"bad_query":        {422, "Each contact needs a name, and a phone number or an email address."},
	"already_used":     {409, "Another item already uses that name or code."},
	"in_use":           {409, "This is still in use, by problem statements or teams. Move those first."},
	"own_account":      {409, "You cannot change your own role or access."},
	"in_a_team":        {409, "This person is in a team. They must leave it before their role can change."},
	"on_a_panel":       {409, "This judge is on a panel. Take them off it before changing their role."},

	"profile_first":       {409, "Add your registration number, gender and mobile number first."},
	"registration_closed": {409, "Registration is not open, so teams cannot be created or joined."},
	"has_team":            {409, "You are already in a team."},
	"pick_statement":      {422, "Choose a problem statement."},
	"statement_full":      {409, "This problem statement already has as many teams as it can take. Choose another."},
	"bad_team_name":       {422, "Use 3 to 40 capital letters, digits, spaces or & . - _ for the team name."},
	"team_name_taken":     {409, "Another team already has this name."},
	"bad_code":            {404, "No team has this code. Check it with your team lead."},
	"team_locked":         {409, "The team is locked now that Round 0 has been submitted or has closed."},
	"team_full":           {409, "This team already has 5 members."},
	"lead_stays":          {409, "The team lead can leave only when nobody else is in the team."},
	"lead_only":           {403, "Only the team lead can do this."},
	"team_large":          {422, "A team can have at most 5 members. Remove someone before submitting."},
	"team_small":          {422, "A team needs at least 2 members before it can submit."},
	"team_woman":          {422, "A team needs at least one woman before it can submit."},
	"not_in_round":        {409, "Your team is not in this round."},
	"round_not_open":      {409, "This round has not opened yet."},
	"round_closed":        {409, "The deadline has passed."},
	"word_count":          {422, "The description must be 100 to 300 words."},
	"missing_link":        {422, "Add every required link."},
	"bad_link":            {422, "Check the links. Each must start with https:// and be on the right site: Google Drive for presentations, GitHub for code."},
	"link_private":        {422, "A link is private. Change its sharing to \"Anyone with the link\" and try again."},
	"link_dead":           {422, "A link does not open. It may be mistyped, deleted or private."},

	"bad_note":        {422, "Write a note of up to 5,000 characters."},
	"teams_final":     {409, "The results of Round 0 are out, so teams can no longer be added."},
	"member_count":    {422, "Add 1 to 5 members."},
	"member_email":    {422, "Each member needs an address ending in @vitstudent.ac.in."},
	"member_twice":    {422, "The same person is listed twice."},
	"member_staff":    {409, "This person has a staff role, so they cannot be in a team."},
	"member_blocked":  {409, "This account is blocked."},
	"member_has_team": {409, "This person is already in a team."},
	"member_details":  {422, "This person has not registered yet. Fill in their registration number, like 24BCE1234, gender and mobile number."},
	"member_reg_no":   {409, "Another account already uses the registration number given for this person."},

	"too_many_rounds":   {409, "There can be at most 10 rounds."},
	"round0_ppt":        {422, "Round 0 always needs the presentation link."},
	"bad_rubric":        {422, "Give each criterion a different name, and whole marks from 1 to 100."},
	"rubric_in_use":     {409, "Judges have started marking with this rubric, so it cannot change."},
	"rubric_first":      {409, "Set the judging criteria for this round first."},
	"publish_first":     {409, "Publish the results of the earlier round first. Marks entry opens for one round at a time."},
	"not_on_panel":      {409, "This judge is not on the team's panel."},
	"other_round_open":  {409, "Marks entry is open for another round. Close it first."},
	"already_published": {409, "The results of this round have been published, so it cannot change."},
	"round_published":   {409, "The results of this round have been published, so it cannot change."},
	"close_marks_first": {409, "Close marks entry for this round first."},
	"decks_waiting":     {409, "Some presentations are still waiting to be checked. See the Teams page. To accept them all as they are, turn the template check off."},
	"round_not_last":    {409, "Only the latest round can be removed, and Round 0 always stays."},
	"round_in_use":      {409, "Teams have already submitted, been marked or qualified in this round, so it cannot be removed."},
	"round_still_open":  {409, "The deadline of this round has not passed yet."},
	"team_moved_on":     {409, "A team has already submitted or been marked in the next round, so it cannot be taken back."},
	"team_won":          {409, "This team is in the list of winners. Remove it there first."},
	"members_moved":     {409, "Someone from this team has joined another team since."},
	"deck_wrong":        {422, "The presentation does not follow the template yet."},
	"deck_link":         {422, "Share the presentation itself, from Google Slides or as a .pptx file in Google Drive. A folder or another kind of file cannot be checked."},
	"deck_kind":         {422, "The file could not be read as a presentation. Share it from Google Slides, or as a .pptx file."},
	"deck_large":        {422, "The presentation is larger than 40 MB. Make its pictures smaller and try again."},
	"deck_heavy":        {422, "The presentation has too much text or too many shapes to be checked. Remove some and try again."},
	"deck_unread":       {422, "Google did not let the site open this presentation for more than 2 hours, so it could not be checked. Share it again, or share a new copy."},
	"template_kind":     {422, "The template has to be a .pptx file with slides before presentations can be checked against it."},
	"file_large":        {413, "The file is larger than 15 MB."},
	"bad_file":          {422, "Use a .pptx without macros, a PDF, or a PNG or JPG picture."},
	"sheet_large":       {413, "The Excel file is larger than 2 MB."},
	"sheet_heavy":       {422, "The file holds far more text or cells than this sheet needs. Copy your rows into a new template and send that."},
	"sheet_kind":        {422, "The file could not be read. Send an Excel file ending in .xlsx, without a password."},
	"sheet_heads":       {422, "The columns were not found. The first row needs the headings Track, Title and Full statement, as in the template."},
	"sheet_empty":       {422, "The file has no problem statements in it yet."},
	"sheet_long":        {422, "The file has more than 500 problem statements. Send it in parts."},
	"sheet_rows":        {422, "Some rows need correcting first. Nothing was saved."},
	"image_size":        {422, "Use a picture between 600 x 400 and 5000 x 5000 pixels."},

	"not_a_judge":        {422, "Everyone on a panel must have the judge role."},
	"judge_name":         {422, "Each judge needs a name of up to 80 characters."},
	"judge_other_role":   {409, "A login given to a judge belongs to someone with another role. Change their role under People first."},
	"judge_twice":        {409, "Two judges on this panel have the same login."},
	"not_finalist":       {422, "Winners can only be teams from the last round."},
	"judge_busy":         {409, "One of these judges is already on another panel in this round."},
	"panel_started":      {409, "This panel has started marking, so its judges and track cannot change."},
	"panel_has_teams":    {409, "Take the teams off this panel before changing its track."},
	"team_marked":        {409, "This team has already been marked by its panel, so it cannot move to another."},
	"check_first":        {409, "Turn on the template check for this round first, under Rounds."},
	"team_not_submitted": {409, "This team has not submitted in this round. The round settings allow only teams that have."},
	"marks_closed":       {409, "Marks entry is closed."},
	"not_your_team":      {403, "This team is not on your panel."},
	"save_first":         {422, "Save the marks of every team first."},
	"frozen":             {409, "These marks are frozen."},
	"marks_missing":      {422, "Enter every mark before freezing."},
	"bad_marks":          {422, "Each mark must be between 0 and its maximum, in halves."},

	"vault_set":      {409, "The password and recovery email have already been set."},
	"vault_empty":    {409, "Set the correction password first, under Safety."},
	"bad_email":      {422, "Enter a valid email address."},
	"weak_password":  {422, "Use 10 to 72 characters."},
	"too_many_tries": {429, "Too many wrong tries. Wait 15 minutes and try again."},
	"wrong_password": {403, "That password is not right."},
	"wrong_code":     {403, "That code is not right."},
	"code_expired":   {403, "That code has expired or been used. Ask for a new one."},
	"mail_off":       {409, "Email has not been set up on this server yet."},
	"mail_failed":    {502, "The email could not be sent. Try again."},

	"bad_winner":       {422, "Choose a team for each place. A track award must go to a team in that track."},
	"winner_twice":     {409, "Each place and each team can appear only once in an award list."},
	"winners_released": {409, "The winners are released. Hide them before changing the list."},
	"no_winners":       {409, "Save the list of winners first."},
	"bad_design":       {422, "Part of the certificate design is not valid."},
}

type known string

func (k known) Error() string { return string(k) }
func fail(code string) error  { return known(code) }

func codeOf(err error) string {
	if errors.As(err, new(deckWrong)) {
		return "deck_wrong"
	}
	var k known
	if errors.As(err, &k) {
		return string(k)
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) && (pg.Code == "23514" || pg.Code == "23502" || strings.HasPrefix(pg.Code, "22")) { // a check, a required field or a malformed value
		return "bad_content"
	}
	if errors.As(err, &pg) && pg.Code == "23503" { // something still refers to it, or it refers to nothing
		return "in_use"
	}
	if errors.As(err, &pg) && pg.Code == "P0001" {
		if _, ok := problems[pg.Message]; ok {
			return pg.Message
		}
	}
	return ""
}

func sendError(w http.ResponseWriter, r *http.Request, err error) {
	code := codeOf(err)
	p, ok := problems[code]
	if !ok {
		if r.Context().Err() == nil {
			slog.Error("failed", "error", err)
		}
		code, p = "internal", problem{500, "Something went wrong on our side. Try again in a moment."}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if p.status == 429 {
		w.Header().Set("Retry-After", map[bool]string{true: "900", false: "60"}[code == "too_many_tries"])
	}
	w.WriteHeader(p.status)
	out := map[string]any{"code": code, "message": p.message}
	var wrong deckWrong
	if errors.As(err, &wrong) {
		out["details"] = wrong
	}
	if pg := (*pgconn.PgError)(nil); ok && errors.As(err, &pg) && pg.Code == "P0001" && pg.Detail != "" { // which member it is about
		out["details"] = []string{pg.Detail}
	}
	json.NewEncoder(w).Encode(out)
}

func reply(w http.ResponseWriter, v any) error {
	var b bytes.Buffer
	if err := json.NewEncoder(&b).Encode(v); err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(b.Bytes())
	return nil
}

func read(r *http.Request, v any) error {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(v) != nil {
		return fail("bad_request")
	}
	if _, err := d.Token(); err != io.EOF {
		return fail("bad_request")
	}
	return nil
}
