//go:build testsignin

package main

import (
	"context"
	"net/http"
	"regexp"

	"github.com/jackc/pgx/v5"
)

// Test builds let made-up people sign in without Google. They refuse to run
// anywhere but localhost with the local database; see loadConfig and openDB.
const testSignIn = true

var testPerson = regexp.MustCompile(`^[a-z0-9.]{1,40}\.test@(vitstudent|vit)\.ac\.in$`)

func (a *app) testRoutes() []route {
	return []route{{"POST", "/api/auth/test", anyone, a.testSignIn}}
}

func (a *app) testSignIn(w http.ResponseWriter, r *http.Request, _ who) error {
	var in struct{ Email, Name string }
	if err := read(r, &in); err != nil {
		return err
	}
	if !testPerson.MatchString(in.Email) {
		return fail("not_vit")
	}
	if err := a.startSession(w, r, "test:"+in.Email, in.Email, in.Name); err != nil {
		return err
	}
	return reply(w, map[string]bool{"ok": true})
}

func seedTestPeople(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `insert into app.users (email, name, role) values
		('admin.test@vit.ac.in', 'Test Admin', 'admin'), ('judge.test@vit.ac.in', 'Test Judge', 'judge'), ('display.test@vit.ac.in', 'Test Display', 'display')
		on conflict (email) do nothing`)
	return err
}
