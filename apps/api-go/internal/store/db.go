package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	_ "github.com/lib/pq"

	"github.com/craft/mono/apps/api-go/ent"
)

// Open connects to the database and reconciles the schema.
//
// The reconciliation is additive and idempotent: a missing table is
// created, a missing column is added, and nothing is dropped. The service
// therefore starts against an empty database without a migration step.
//
// Destructive changes stay a deliberate, separate operation. A service
// never drops a column on itself at boot.
//
// @param url - The connection string.
// @param ctx - The context for the connection and reconciliation.
// @return The Ent client, the driver and the function that closes the connection.
func Open(ctx context.Context, url string) (*ent.Client, *entsql.Driver, func() error, error) {
	driver, err := entsql.Open(dialect.Postgres, url)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("open database: %w", err)
	}

	// The reconciliation needs DDL rights. In production the role is
	// separated from the application role and the reconciliation runs as
	// a job; in development the application role owns the schema.
	if err := ping(ctx, url); err != nil {
		_ = driver.Close()
		return nil, nil, nil, fmt.Errorf("ping database: %w", err)
	}

	client := ent.NewClient(ent.Driver(driver))

	if err := Reconcile(ctx, driver); err != nil {
		_ = client.Close()
		return nil, nil, nil, err
	}

	return client, driver, client.Close, nil
}

// Reconcile brings the database in line with the declared schema.
//
// The Ent schema is generated from the shared declarative schema, so the
// tables it declares are the ones the platform owns.
//
// The reconciliation is additive and idempotent: a missing table is
// created, a missing column is added, and nothing is dropped.
func Reconcile(ctx context.Context, driver *entsql.Driver) error {
	// Every runtime reconciles into the same schema, with the tables
	// addressed explicitly.
	if _, err := driver.ExecContext(ctx, `CREATE SCHEMA IF NOT EXISTS "craft"`); err != nil {
		return fmt.Errorf("create schema: %w", err)
	}

	client := ent.NewClient(ent.Driver(driver))

	// Ent's schema creator is additive by default: it creates what is
	// missing and leaves everything else alone.
	if err := client.Schema.Create(ctx); err != nil {
		return fmt.Errorf("reconcile schema: %w", err)
	}
	return nil
}

// ping checks that the database accepts connections.
//
// The pq package exposes a low-level driver; the standard library's
// database/sql gives the connection pool the service actually uses.
func ping(ctx context.Context, url string) error {
	db, err := sql.Open("postgres", url)
	if err != nil {
		return err
	}
	defer db.Close()

	return db.PingContext(ctx)
}

// WaitForDatabase blocks until the database answers, or the deadline passes.
//
// The container stack starts the database and the services at the same
// time, so a service may arrive before the database is ready.
func WaitForDatabase(ctx context.Context, url string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)

	var lastErr error
	for time.Now().Before(deadline) {
		err := ping(ctx, url)
		if err == nil {
			return nil
		}
		lastErr = err

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}

	return fmt.Errorf("database not ready after %s: %w", timeout, lastErr)
}
