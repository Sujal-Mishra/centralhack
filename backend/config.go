package main

import (
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type config struct {
	base         *url.URL // the public address, such as https://yantra.example
	databaseURL  string
	redisURL     string
	googleID     string
	googleSecret string
	smtp         string
	secure       bool // served over HTTPS
}

func envOr(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

// onVercel is set by Vercel itself. It has no secret files; its own encrypted settings are the only way in.
var onVercel = os.Getenv("VERCEL") == "1"

// secret reads one file from the secrets folder. On our own server secrets are never environment
// variables, which show up in container listings and crash reports.
func secret(name string) string {
	if onVercel {
		return strings.TrimSpace(os.Getenv(strings.ToUpper(name)))
	}
	b, err := os.ReadFile(filepath.Join(envOr("SECRETS", "/run/secrets"), name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func loadConfig() (config, error) {
	base, err := url.Parse(os.Getenv("SITE_URL"))
	if err != nil || base.Host == "" || (base.Path != "" && base.Path != "/") {
		return config{}, errors.New("SITE_URL must be the site's address, such as https://yantra.example")
	}
	base.Path = ""
	c := config{base: base, databaseURL: secret("database_url_api"), redisURL: secret("redis_url"), googleID: secret("google_client_id"), googleSecret: secret("google_client_secret"), smtp: secret("smtp_url"), secure: base.Scheme == "https"}
	if !c.secure && !localHost(base.Hostname()) {
		return c, errors.New("SITE_URL must start with https:// unless the site runs on localhost")
	}
	if c.databaseURL == "" || c.redisURL == "" && !onVercel {
		return c, errors.New("the database_url_api and redis_url secrets are needed")
	}
	if !testSignIn && (c.googleID == "" || c.googleSecret == "") {
		return c, errors.New("the google_client_id and google_client_secret secrets are needed")
	}
	if testSignIn && !localHost(base.Hostname()) {
		return c, errors.New("this is a test build: it only runs on localhost")
	}
	return c, nil
}

func localHost(h string) bool {
	ip := net.ParseIP(h)
	return h == "localhost" || (ip != nil && ip.IsLoopback())
}
