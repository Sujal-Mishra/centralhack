package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"
)

const (
	sessionCookie = "yantra_session"
	flowCookie    = "yantra_sign_in"
	cacheFor      = time.Minute
)

func random() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// cookie makes one that scripts cannot read. Over HTTPS the __Host- name ties it to exactly this site.
func (a *app) cookie(name, value string, age time.Duration) *http.Cookie {
	c := &http.Cookie{Name: a.cookieName(name), Value: value, Path: "/", MaxAge: int(age.Seconds()), HttpOnly: true, Secure: a.cfg.secure, SameSite: http.SameSiteLaxMode}
	if value == "" {
		c.MaxAge = -1
	}
	return c
}

func (a *app) cookieName(name string) string {
	if a.cfg.secure {
		return "__Host-" + name
	}
	return name
}

func (a *app) token(r *http.Request) []byte {
	c, err := r.Cookie(a.cookieName(sessionCookie))
	if err != nil || len(c.Value) != 43 {
		return nil
	}
	h := sha256.Sum256([]byte(c.Value))
	return h[:]
}

func cacheKey(tokenHash []byte) string { return "session:" + hex.EncodeToString(tokenHash) }

// session finds who is asking. The answer is kept in Redis for a minute at most, and dropped at once on a change.
func (a *app) session(r *http.Request) (who, error) {
	hash := a.token(r)
	if hash == nil {
		return who{}, nil
	}
	ctx := r.Context()
	short, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	var p who
	if a.limit.up() {
		if b, err := a.cache.Get(short, cacheKey(hash)).Bytes(); err == nil && json.Unmarshal(b, &p) == nil && time.Now().Before(p.Expires) {
			return p, nil
		}
	}
	// While an address floods the site, made-up sessions from it take turns, so they cannot keep the database busy.
	// Sessions this copy has seen working do not wait.
	seen := "seen:" + string(hash)
	if a.limit.markedShared(ctx, "flood:"+clientIP(r)) && !a.limit.marked(seen) {
		select {
		case a.doubtful <- struct{}{}:
			defer func() { <-a.doubtful }()
		case <-ctx.Done():
			return who{}, fail("slow_down")
		}
	}
	err := a.db.QueryRow(ctx, `select id::text, role, expires_at from app.session_user($1)`, hash).Scan(&p.ID, &p.Role, &p.Expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return who{}, nil
	}
	if err != nil {
		return who{}, err
	}
	a.limit.mark(seen, 10*time.Minute)
	if b, err := json.Marshal(p); err == nil && a.limit.up() {
		a.cache.Set(short, cacheKey(hash), b, cacheFor)
	}
	return p, nil
}

func (a *app) forget(ctx context.Context, hashes [][]byte) {
	if a.limit.off {
		return
	}
	for _, h := range hashes {
		if err := a.cache.Del(ctx, cacheKey(h)).Err(); err != nil {
			slog.Warn("a signed-out session may last up to a minute", "error", err)
		}
	}
}

func (a *app) startSession(w http.ResponseWriter, r *http.Request, sub, email, name string) error {
	token := random()
	h := sha256.Sum256([]byte(token))
	b, old := &pgx.Batch{}, a.token(r)
	b.Queue(`select app.sign_in($1, $2, $3, $4)`, sub, email, name, h[:])
	if old != nil { // end the session this browser had before
		b.Queue(`select app.sign_out($1)`, old)
	}
	if err := a.db.SendBatch(r.Context(), b).Close(); err != nil {
		return err
	}
	if old != nil {
		a.forget(r.Context(), [][]byte{old})
	}
	http.SetCookie(w, a.cookie(sessionCookie, token, 7*24*time.Hour))
	return nil
}

func (a *app) signOut(w http.ResponseWriter, r *http.Request, _ who) error {
	if h := a.token(r); h != nil {
		if _, err := a.db.Exec(r.Context(), `select app.sign_out($1)`, h); err != nil {
			return err
		}
		a.forget(r.Context(), [][]byte{h})
	}
	http.SetCookie(w, a.cookie(sessionCookie, "", 0))
	return reply(w, map[string]bool{"ok": true})
}

func (a *app) signInOptions(w http.ResponseWriter, r *http.Request, _ who) error {
	return reply(w, map[string]bool{"google": a.cfg.googleID != "" && a.cfg.googleSecret != "", "test": testSignIn})
}

// ---- Google

type flow struct{ State, Nonce, Verifier, Next string }

func (a *app) oauth() *oauth2.Config {
	return &oauth2.Config{
		ClientID: a.cfg.googleID, ClientSecret: a.cfg.googleSecret, RedirectURL: a.cfg.base.String() + "/api/auth/google/callback", Scopes: []string{"openid", "email", "profile"},
		Endpoint: googleEndpoint,
	}
}

// safeNext allows only a plain path on this site, so sign-in can't be used to send people elsewhere.
var safeNext = regexp.MustCompile(`^/([a-z0-9-]+(/[a-z0-9-]+)*)?$`)

func (a *app) googleStart(w http.ResponseWriter, r *http.Request, _ who) error {
	if a.cfg.googleID == "" {
		return fail("google_failed")
	}
	f := flow{State: random(), Nonce: random(), Verifier: oauth2.GenerateVerifier(), Next: r.URL.Query().Get("next")}
	if !safeNext.MatchString(f.Next) {
		f.Next = "/dashboard"
	}
	b, _ := json.Marshal(f)
	http.SetCookie(w, a.cookie(flowCookie, base64.RawURLEncoding.EncodeToString(b), 10*time.Minute))
	http.Redirect(w, r, a.oauth().AuthCodeURL(f.State, oidc.Nonce(f.Nonce), oauth2.S256ChallengeOption(f.Verifier), oauth2.SetAuthURLParam("prompt", "select_account")), http.StatusSeeOther)
	return nil
}

// Google's addresses and signing keys. The keys are fetched when first needed. Tests put a stand-in here.
var (
	googleEndpoint             = oauth2.Endpoint{AuthURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: "https://oauth2.googleapis.com/token", AuthStyle: oauth2.AuthStyleInParams}
	googleKeys     oidc.KeySet = oidc.NewRemoteKeySet(context.Background(), "https://www.googleapis.com/oauth2/v3/certs")
)

func (a *app) googleCallback(w http.ResponseWriter, r *http.Request, _ who) error {
	next, err := a.finishGoogle(w, r)
	http.SetCookie(w, a.cookie(flowCookie, "", 0))
	if err != nil {
		code := codeOf(err)
		if code == "" {
			slog.Error("google sign-in", "error", err)
			code = "google_failed"
		}
		next = "/sign-in?problem=" + url.QueryEscape(code)
	}
	http.Redirect(w, r, next, http.StatusSeeOther)
	return nil
}

func (a *app) finishGoogle(w http.ResponseWriter, r *http.Request) (string, error) {
	c, err := r.Cookie(a.cookieName(flowCookie))
	if err != nil {
		return "", fail("google_failed")
	}
	var f flow
	b, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil || json.Unmarshal(b, &f) != nil || f.State == "" {
		return "", fail("google_failed")
	}
	q := r.URL.Query()
	if subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(f.State)) != 1 || q.Get("code") == "" {
		return "", fail("google_failed")
	}
	t, err := a.oauth().Exchange(r.Context(), q.Get("code"), oauth2.VerifierOption(f.Verifier))
	if err != nil {
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			err = errors.New("google refused the code: " + re.ErrorCode) // without the response body
		}
		return "", err
	}
	raw, _ := t.Extra("id_token").(string)
	id, err := oidc.NewVerifier("https://accounts.google.com", googleKeys, &oidc.Config{ClientID: a.cfg.googleID}).Verify(r.Context(), raw)
	if err != nil {
		return "", err
	}
	var claims struct {
		Email    string `json:"email"`
		Verified bool   `json:"email_verified"`
		Domain   string `json:"hd"`
		Name     string `json:"name"`
	}
	if err := id.Claims(&claims); err != nil {
		return "", err
	}
	if subtle.ConstantTimeCompare([]byte(id.Nonce), []byte(f.Nonce)) != 1 {
		return "", fail("google_failed")
	}
	// `hd` is set by Google only for accounts the college itself manages, so a personal
	// Google account made with a VIT-looking address does not pass.
	_, domain, _ := strings.Cut(strings.ToLower(claims.Email), "@")
	if !claims.Verified || (domain != "vitstudent.ac.in" && domain != "vit.ac.in") || !strings.EqualFold(claims.Domain, domain) {
		return "", fail("not_vit")
	}
	if !safeNext.MatchString(f.Next) {
		f.Next = "/dashboard"
	}
	return f.Next, a.startSession(w, r, id.Subject, claims.Email, claims.Name)
}
