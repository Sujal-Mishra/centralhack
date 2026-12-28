package main

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Database hosts inside our own private Docker network. Any other must use checked TLS.
var privateHosts = map[string]bool{"db": true, "testdb": true}

func checkTLS(c *pgx.ConnConfig) error {
	if privateHosts[c.Host] {
		return nil
	}
	if c.TLSConfig == nil || c.TLSConfig.InsecureSkipVerify || len(c.Fallbacks) > 0 {
		return errors.New("a database outside this server needs sslmode=verify-full in its address")
	}
	return nil
}

func openDB(ctx context.Context, address string) (*pgxpool.Pool, error) {
	c, err := parseDB(address)
	if err != nil {
		return nil, err
	}
	if err := checkTLS(c.ConnConfig); err != nil {
		return nil, err
	}
	if testSignIn && !privateHosts[c.ConnConfig.Host] {
		return nil, errors.New("this is a test build: it only uses the local database")
	}
	// Works through Supabase's connection pooler too, which does not keep prepared statements.
	c.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeCacheDescribe
	c.MaxConnLifetime, c.MaxConnIdleTime = 30*time.Minute, 5*time.Minute
	if c.MaxConns < 12 {
		c.MaxConns = 12
	}
	// Opening a connection takes several trips, so some are kept ready. One that was used in the last half
	// minute is trusted; an older one is checked first.
	c.MinIdleConns = 4
	c.ShouldPing = func(_ context.Context, p pgxpool.ShouldPingParams) bool { return p.IdleDuration > 30*time.Second }
	c.ConnConfig.RuntimeParams["application_name"] = "yantra"
	return pgxpool.NewWithConfig(ctx, c)
}

// parseDB reads a database address. Where there are no secret files, the certificate to trust comes from the
// setting itself instead of the file the address names.
func parseDB(address string) (*pgxpool.Config, error) {
	invalid := errors.New("the database address is not valid") // the real error may repeat the password
	var trusted *x509.CertPool
	if onVercel {
		u, err := url.Parse(address)
		if err != nil {
			return nil, invalid
		}
		q := u.Query()
		if q.Has("sslrootcert") {
			q.Del("sslrootcert")
			trusted = x509.NewCertPool()
			// A setting pasted on one line has its line breaks written out.
			if !trusted.AppendCertsFromPEM([]byte(strings.ReplaceAll(secret("supabase_ca"), `\n`, "\n"))) {
				return nil, errors.New("the SUPABASE_CA setting is not a certificate")
			}
		}
		u.RawQuery = q.Encode()
		address = u.String()
	}
	c, err := pgxpool.ParseConfig(address)
	if err != nil {
		return nil, invalid
	}
	if trusted != nil && c.ConnConfig.TLSConfig != nil {
		c.ConnConfig.TLSConfig.RootCAs = trusted
	}
	return c, nil
}

// checkAPIRole stops the server if its database account could get around row-level security.
func checkAPIRole(ctx context.Context, db *pgxpool.Pool) error {
	var strong bool
	err := db.QueryRow(ctx, `select r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb
		or exists (select from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and pg_has_role(current_user, c.relowner, 'member'))
		from pg_roles r where r.rolname = current_user`).Scan(&strong)
	if err != nil {
		return fmt.Errorf("could not check the database account: %w", err)
	}
	if strong {
		return errors.New("the website's database account is too powerful; use the yantra_api account")
	}
	return nil
}

// as runs the queued statements with the database told who is asking. They travel together and are one
// transaction, so a request costs a single trip to the database however many statements it needs. That matters
// when the database is in another country.
func (a *app) as(ctx context.Context, user string, queue func(*pgx.Batch)) error {
	b := &pgx.Batch{}
	b.Queue(`select set_config('app.user_id', $1, true)`, user)
	queue(b)
	return a.db.SendBatch(ctx, b).Close()
}

// all collects every row of a queued statement.
func all[T any](q *pgx.QueuedQuery, into *[]T, row pgx.RowToFunc[T]) {
	q.Query(func(rows pgx.Rows) (err error) {
		*into, err = pgx.CollectRows(rows, row)
		return err
	})
}

// migrate brings the database up to date. It runs with the owner account, which the website never has.
func migrate(ctx context.Context, owner, api, admin, dir string) error {
	oc, err := pgx.ParseConfig(owner)
	if err != nil || owner == "" {
		return errors.New("the database_url_owner secret is missing or not valid")
	}
	ac, err := pgx.ParseConfig(api)
	if err != nil || api == "" || ac.Password == "" {
		return errors.New("the database_url_api secret is missing or not valid")
	}
	if err := checkTLS(oc); err != nil {
		return err
	}
	if testSignIn && !privateHosts[oc.Host] {
		return errors.New("this is a test build: it only uses the local database")
	}
	oc.DefaultQueryExecMode = pgx.QueryExecModeExec
	db, err := pgx.ConnectConfig(ctx, oc)
	if err != nil {
		return fmt.Errorf("could not reach the database: %w", err)
	}
	defer db.Close(ctx)

	files, err := filepath.Glob(filepath.Join(dir, "*.sql"))
	if err != nil || len(files) == 0 {
		return errors.New("no migrations found")
	}
	sort.Strings(files)
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// format(%L) quotes the password, which a role statement cannot take as a parameter.
		var statement string
		if err := tx.QueryRow(ctx, `select format('%s role yantra_api login password %L', case when exists (select from pg_roles where rolname = 'yantra_api') then 'alter' else 'create' end, $1::text) from pg_advisory_xact_lock(727000)`, ac.Password).Scan(&statement); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, statement); err != nil {
			return errors.New("could not set up the yantra_api account")
		}
		if _, err := tx.Exec(ctx, `create schema if not exists migrations; revoke all on schema migrations from public; create table if not exists migrations.done (name text primary key, checksum text not null, at timestamptz not null default now()); alter table migrations.done enable row level security`, pgx.QueryExecModeSimpleProtocol); err != nil {
			return err
		}
		for _, f := range files {
			body, err := os.ReadFile(f)
			if err != nil {
				return err
			}
			sum := sha256.Sum256(body)
			name, want, have := filepath.Base(f), hex.EncodeToString(sum[:]), ""
			err = tx.QueryRow(ctx, `select checksum from migrations.done where name = $1`, name).Scan(&have)
			if err == nil && have != want {
				return fmt.Errorf("%s was changed after it was applied; add a new file instead", name)
			}
			if err == nil {
				continue
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			if _, err := tx.Exec(ctx, string(body), pgx.QueryExecModeSimpleProtocol); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			if _, err := tx.Exec(ctx, `insert into migrations.done (name, checksum) values ($1, $2)`, name, want); err != nil {
				return err
			}
			slog.Info("applied", "file", name)
		}
		if admin == "" {
			slog.Warn("no default admin yet: fill in the default_admin_email secret and run this again")
		} else if _, err := tx.Exec(ctx, `select app.ensure_default_admin($1)`, admin); err != nil {
			return err
		}
		return seedTestPeople(ctx, tx)
	})
}
