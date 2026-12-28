package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// Without Redis, a short limit must not wipe what a long one has counted.
func TestLimitsWithoutRedis(t *testing.T) {
	l := newLimiter(nil)
	l.off = true
	passed := 0
	for range 30 {
		l.allow(context.Background(), "ip", 1000, time.Minute)
		if l.allow(context.Background(), "guess", 10, 1000*time.Hour) {
			passed++
		}
		l.allow(context.Background(), "code", 1000, time.Hour)
	}
	if passed != 10 {
		t.Errorf("%d guesses passed, want 10", passed)
	}
}

// Something given back is no longer counted, and nothing goes below zero.
func TestTakeBack(t *testing.T) {
	l := newLimiter(nil)
	l.off = true
	for range 20 {
		ok, back := l.take(context.Background(), "x", 2, 1000*time.Hour)
		if !ok {
			t.Fatal("a try that was given back is still counted")
		}
		back()
		back()
	}
	for i := range 3 {
		if l.allow(context.Background(), "x", 2, 1000*time.Hour) != (i < 2) {
			t.Errorf("try %d", i)
		}
	}
}

// The health address is not limited, so a made-up session must not make it ask the database. There is none here.
func TestHealthAsksNothing(t *testing.T) {
	a := newApp(config{}, nil, nil)
	i := slices.IndexFunc(a.routes(), func(r route) bool { return r.path == "/api/health" })
	r := httptest.NewRequest("GET", "/api/health", nil)
	r.AddCookie(&http.Cookie{Name: a.cookieName(sessionCookie), Value: strings.Repeat("a", 43)})
	w := httptest.NewRecorder()
	if err := a.enter(w, r, a.routes()[i]); err != nil || w.Code != 200 {
		t.Fatalf("%d %v", w.Code, err)
	}
}
