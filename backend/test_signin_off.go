//go:build !testsignin

package main

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// The real build has no test sign-in: the code is not in the program at all.
const testSignIn = false

func (a *app) testRoutes() []route                        { return nil }
func seedTestPeople(ctx context.Context, tx pgx.Tx) error { return nil }
