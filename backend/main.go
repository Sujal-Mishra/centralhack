// The Yantra 2027 server. `server` runs the website's API; `server migrate` prepares the database.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	var err error
	switch {
	case len(os.Args) == 2 && os.Args[1] == "migrate":
		err = migrate(ctx, secret("database_url_owner"), secret("database_url_api"), secret("default_admin_email"), envOr("MIGRATIONS", "/database/migrations"))
	case len(os.Args) == 2 && os.Args[1] == "healthy":
		err = healthy()
	case len(os.Args) == 1:
		err = serve(ctx)
	default:
		err = errors.New("usage: server [migrate|healthy]")
	}
	if err != nil {
		slog.Error("stopped", "error", err)
		os.Exit(1)
	}
}

func serve(ctx context.Context) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	db, err := openDB(ctx, cfg.databaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := checkAPIRole(ctx, db); err != nil {
		return err
	}
	off := cfg.redisURL == "" // allowed on Vercel only; limits are then counted by each copy of the server on its own
	if off {
		cfg.redisURL = "redis://127.0.0.1:1"
	}
	opts, err := redis.ParseURL(cfg.redisURL)
	if err != nil {
		return errors.New("the Redis address is not valid")
	}
	cache := redis.NewClient(opts)
	defer cache.Close()

	a := newApp(cfg, db, cache)
	a.limit.off = off
	if a.mail, err = newMailer(cfg.smtp); err != nil {
		return err
	}
	if !off {
		go a.listen(ctx)
	}
	go a.deadlines(ctx)
	go a.waiting(ctx)
	s := &http.Server{
		Addr: ":" + envOr("PORT", "8000"), Handler: a.handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 16 << 10,
	}
	go func() {
		<-ctx.Done()
		close(a.hub.end)
		end, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		s.Shutdown(end)
	}()
	slog.Info("ready", "test_sign_in", testSignIn)
	if err := s.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func healthy() error {
	c := http.Client{Timeout: 3 * time.Second}
	r, err := c.Get("http://127.0.0.1:8000/api/health")
	if err != nil {
		return err
	}
	r.Body.Close()
	if r.StatusCode != 200 {
		return errors.New("not healthy")
	}
	return nil
}

type app struct {
	cfg      config
	db       *pgxpool.Pool
	cache    *redis.Client
	limit    *limiter
	hub      *hub
	mail     mailer            // nil until email is set up
	web      http.RoundTripper // for checking teams' links
	decks    chan struct{}     // a place for each presentation that may be read at once
	bigDecks chan struct{}     // and for each large one
	reading  chan struct{}     // and for each one being unpacked
	hurry    chan struct{}     // wakes the one that works through those waiting
	doubtful chan struct{}     // and for each unknown session being looked up during a flood
	heavy    chan struct{}     // a place for each big job that may run at once

	filling    sync.Mutex // one database read for the public pages at a time
	holding    sync.Mutex // guards the two below
	held       []byte
	heldUntil  time.Time
	contentGen atomic.Uint64
}

func newApp(cfg config, db *pgxpool.Pool, cache *redis.Client) *app {
	return &app{cfg: cfg, db: db, cache: cache, limit: newLimiter(cache), hub: newHub(), web: http.DefaultTransport, heavy: make(chan struct{}, 2), decks: make(chan struct{}, 32), bigDecks: make(chan struct{}, 4), reading: make(chan struct{}, 8), hurry: make(chan struct{}, 1), doubtful: make(chan struct{}, 4)}
}
