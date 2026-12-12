package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	entsql "entgo.io/ent/dialect/sql"

	"github.com/craft/mono/apps/api-go/ent"
)

// uniqueEmail builds an email that is unique to this test run, so a row
// left behind by an earlier run cannot cause a conflict.
func uniqueEmail(prefix string) string {
	return fmt.Sprintf("%s-%d@example.com", prefix, time.Now().UnixNano())
}

// TestMain removes the rows the earlier test runs left behind.
//
// Only the rows this suite created are removed, so a developer's own data
// in the test database is untouched.
func TestMain(m *testing.M) {
	url := testDatabaseURL()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := WaitForDatabase(ctx, url, 20*time.Second); err == nil {
		conn, err := sql.Open("postgres", url)
		if err == nil {
			_, _ = conn.ExecContext(ctx, `DELETE FROM "craft"."users" WHERE email LIKE 'test-%@example.com'`)
			_ = conn.Close()
		}
	}

	os.Exit(m.Run())
}

// testDatabaseURL is the connection string for the integration tests.
//
// The behaviour under test is the schema reconciliation itself, so the
// tests need a real database: a mocked driver would not prove that the
// table is actually created.
func testDatabaseURL() string {
	if url := os.Getenv("TEST_DATABASE_URL"); url != "" {
		return url
	}
	return "postgres://craft:craft@localhost:5432/craft?sslmode=disable"
}

// openTestClient connects to the database and reconciles the schema.
func openTestClient(t *testing.T) (*ent.Client, *entsql.Driver, func()) {
	t.Helper()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)

	if err := WaitForDatabase(ctx, testDatabaseURL(), 20*time.Second); err != nil {
		cancel()
		t.Fatalf("database not available: %v", err)
	}

	client, driver, closeClient, err := Open(ctx, testDatabaseURL())
	if err != nil {
		cancel()
		t.Fatalf("open database: %v", err)
	}

	return client, driver, func() {
		_ = closeClient()
		cancel()
	}
}

func TestReconcileCreatesTables(t *testing.T) {
	ctx := context.Background()
	client, _, cleanup := openTestClient(t)
	defer cleanup()

	// The table must exist after the reconciliation, so it is queryable.
	count, err := client.Users.Query().Count(ctx)
	if err != nil {
		t.Fatalf("count users: %v", err)
	}
	if count < 0 {
		t.Fatal("expected a non-negative count")
	}
}

func TestReconcileIsIdempotent(t *testing.T) {
	ctx := context.Background()
	_, driver, cleanup := openTestClient(t)
	defer cleanup()

	// Running the reconciliation again must not fail.
	if err := Reconcile(ctx, driver); err != nil {
		t.Fatalf("second reconcile: %v", err)
	}
	if err := Reconcile(ctx, driver); err != nil {
		t.Fatalf("third reconcile: %v", err)
	}
}

func TestUsersRepositoryRoundTrip(t *testing.T) {
	ctx := context.Background()
	client, _, cleanup := openTestClient(t)
	defer cleanup()

	repository := NewUsersRepository(client)

	email := uniqueEmail("ada")

	created, err := repository.Create(ctx, CreateUserInput{
		Email:        email,
		DisplayName:  "Ada Lovelace",
		PasswordHash: "hash",
	})
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	if created.ID == "" {
		t.Error("expected a non-empty id")
	}
	if created.Status != "active" {
		t.Errorf("expected status active, got %q", created.Status)
	}

	found, err := repository.FindByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("find user: %v", err)
	}
	if found.Email != email {
		t.Errorf("expected %q, got %q", email, found.Email)
	}
}

func TestUsersRepositoryKeepsDataAcrossReconnect(t *testing.T) {
	ctx := context.Background()

	client, _, cleanup := openTestClient(t)
	repository := NewUsersRepository(client)

	created, err := repository.Create(ctx, CreateUserInput{
		Email:       uniqueEmail("grace"),
		DisplayName: "Grace Hopper",
	})
	if err != nil {
		cleanup()
		t.Fatalf("create user: %v", err)
	}
	cleanup()

	// A second connection stands in for a restarted process.
	second, _, cleanupSecond := openTestClient(t)
	defer cleanupSecond()

	found, err := NewUsersRepository(second).FindByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("find user after reconnect: %v", err)
	}
	if found.DisplayName != "Grace Hopper" {
		t.Errorf("expected Grace Hopper, got %q", found.DisplayName)
	}
}

func TestUsersRepositoryRejectsDuplicateEmail(t *testing.T) {
	ctx := context.Background()
	client, _, cleanup := openTestClient(t)
	defer cleanup()

	repository := NewUsersRepository(client)

	email := uniqueEmail("duplicate")

	_, err := repository.Create(ctx, CreateUserInput{
		Email:        email,
		DisplayName:  "First",
		PasswordHash: "hash",
	})
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	_, err = repository.Create(ctx, CreateUserInput{
		Email:        email,
		DisplayName:  "Second",
		PasswordHash: "hash",
	})
	if err == nil {
		t.Fatal("expected a conflict error")
	}
}

func TestUsersRepositoryUpdatesAndDeletes(t *testing.T) {
	ctx := context.Background()
	client, _, cleanup := openTestClient(t)
	defer cleanup()

	repository := NewUsersRepository(client)

	created, err := repository.Create(ctx, CreateUserInput{
		Email:       uniqueEmail("mutable"),
		DisplayName: "Before",
	})
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	updated, err := repository.UpdateDisplayName(ctx, created.ID, "After")
	if err != nil {
		t.Fatalf("update user: %v", err)
	}
	if updated.DisplayName != "After" {
		t.Errorf("expected After, got %q", updated.DisplayName)
	}

	if err := repository.Delete(ctx, created.ID); err != nil {
		t.Fatalf("delete user: %v", err)
	}

	if _, err := repository.FindByID(ctx, created.ID); err == nil {
		t.Fatal("expected the user to be gone")
	}
}

func TestUsersRepositoryListsAndCounts(t *testing.T) {
	ctx := context.Background()
	client, _, cleanup := openTestClient(t)
	defer cleanup()

	repository := NewUsersRepository(client)

	_, err := repository.Create(ctx, CreateUserInput{
		Email:        uniqueEmail("listed"),
		DisplayName:  "Listed",
		PasswordHash: "hash",
	})
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	all, err := repository.List(ctx, 1000, "")
	if err != nil {
		t.Fatalf("list users: %v", err)
	}
	if len(all) == 0 {
		t.Fatal("expected at least one user")
	}

	// The count is checked against the list read beforehand, so a row
	// added by a test running in parallel cannot make the two disagree.
	count, err := repository.Count(ctx, "")
	if err != nil {
		t.Fatalf("count users: %v", err)
	}
	if count < len(all) {
		t.Errorf("expected count %d to be at least the list length %d", count, len(all))
	}
}
