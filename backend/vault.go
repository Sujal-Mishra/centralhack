package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---- the correction password and emailed codes. Neither ever appears in an answer or a log.

// guess runs something that needs the password or a code, and limits wrong tries: for each person, and for all judges
// together and all admins together, so that judges cannot use up what admins have. A try is counted before it runs, so
// many at once cannot slip past, and is given back when the secret was not wrong. A failure on our side stays counted.
func (a *app) guess(ctx context.Context, p who, do func() error) error {
	own, ownBack := a.limit.take(ctx, "guess:"+p.ID, 10, 15*time.Minute)
	if !own {
		ownBack()
		return fail("too_many_tries")
	}
	all, allBack := a.limit.take(ctx, "guess:all:"+p.Role, 40, 15*time.Minute)
	if !all {
		ownBack()
		allBack()
		return fail("too_many_tries")
	}
	err := do()
	switch codeOf(err) {
	case "wrong_password", "wrong_code", "code_expired":
	case "":
		if err == nil {
			ownBack()
			allBack()
		}
	default:
		ownBack()
		allBack()
	}
	return err
}

func (a *app) vaultState(w http.ResponseWriter, r *http.Request, p who) error {
	return a.ask(w, r, p, `select app.vault_state() || jsonb_build_object('email_ready', $1::boolean)`, a.mail != nil)
}

func (a *app) setVault(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ Email, Password string }
	if err := read(r, &in); err != nil {
		return err
	}
	if m, err := mail.ParseAddress(in.Email); err != nil || m.Address != strings.TrimSpace(in.Email) {
		return fail("bad_email")
	}
	return a.ask(w, r, p, `select app.set_vault($1, $2)`, in.Email, in.Password)
}

func (a *app) sendCode(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ For string }
	if err := read(r, &in); err != nil {
		return err
	}
	if a.mail == nil {
		return fail("mail_off")
	}
	if !a.limit.allow(r.Context(), "code", 6, time.Hour) {
		return fail("slow_down")
	}
	n, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		return err
	}
	code, to := fmt.Sprintf("%08d", n), ""
	err = a.as(r.Context(), p.ID, func(b *pgx.Batch) {
		b.Queue(`select app.store_code($1, $2)`, code, in.For).QueryRow(func(row pgx.Row) error { return row.Scan(&to) })
	})
	if err != nil {
		return err
	}
	what := "reset the correction password"
	if in.For == "delete" {
		what = "delete a team"
	} else if in.For == "round" {
		what = "remove a round"
	}
	if err := a.mail(to, "Yantra 2027: your code", "Code: "+code+"\r\n\r\nAn admin asked to "+what+". The code works once, for 10 minutes.\r\nIf nobody on your team asked for it, do not share it, and check the activity log.\r\n"); err != nil {
		slog.Error("email not sent") // the mail server's own words may repeat the address
		return fail("mail_failed")
	}
	return reply(w, map[string]bool{"ok": true})
}

func (a *app) resetPassword(w http.ResponseWriter, r *http.Request, p who) error {
	var in struct{ Code, Password string }
	if err := read(r, &in); err != nil {
		return err
	}
	return a.guess(r.Context(), p, func() error {
		return a.ask(w, r, p, `select app.reset_password($1, $2)`, in.Code, in.Password)
	})
}

func (a *app) deleteTeam(w http.ResponseWriter, r *http.Request, p who) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct{ Password, Code string }
	if err := read(r, &in); err != nil {
		return err
	}
	return a.guess(r.Context(), p, func() error {
		return a.shown(w, r, p, `select app.delete_team($1, $2, $3)`, id, in.Password, in.Code)
	})
}

// ---- sending email

type mailer func(to, subject, text string) error

// newMailer reads an address such as smtp://user:password@host:587?from=name@example.com. The connection is
// always encrypted and checked; only the local test inbox is an exception.
func newMailer(address string) (mailer, error) {
	if address == "" {
		return nil, nil
	}
	bad := errors.New("the smtp_url secret is not valid") // without repeating it
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "smtp" && u.Scheme != "smtps") || u.Hostname() == "" || u.Port() == "" {
		return nil, bad
	}
	from, err := mail.ParseAddress(u.Query().Get("from"))
	if err != nil {
		return nil, bad
	}
	inbox := testSignIn && u.Hostname() == "inbox"
	return func(to, subject, text string) error {
		d := net.Dialer{Timeout: 10 * time.Second}
		safe := &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12}
		var c net.Conn
		var err error
		if u.Scheme == "smtps" {
			c, err = tls.DialWithDialer(&d, "tcp", u.Host, safe)
		} else {
			c, err = d.Dial("tcp", u.Host)
		}
		if err != nil {
			return err
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(15 * time.Second))
		s, err := smtp.NewClient(c, u.Hostname())
		if err != nil {
			return err
		}
		if u.Scheme == "smtp" && !inbox {
			if err := s.StartTLS(safe); err != nil {
				return err
			}
		}
		if pw, ok := u.User.Password(); ok && !inbox {
			if err := s.Auth(smtp.PlainAuth("", u.User.Username(), pw, u.Hostname())); err != nil {
				return err
			}
		}
		if err := s.Mail(from.Address); err != nil {
			return err
		}
		if err := s.Rcpt(to); err != nil {
			return err
		}
		w, err := s.Data()
		if err != nil {
			return err
		}
		id := make([]byte, 12)
		rand.Read(id)
		_, domain, _ := strings.Cut(from.Address, "@")
		fmt.Fprintf(w, "From: %s\r\nTo: <%s>\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%x@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n%s", from, to, subject, time.Now().Format(time.RFC1123Z), id, domain, text)
		if err := w.Close(); err != nil {
			return err
		}
		return s.Quit()
	}, nil
}
