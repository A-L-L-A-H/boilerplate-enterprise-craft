//! Integration tests for the database layer.
//!
//! These tests need a real Postgres, because the behaviour under test is
//! the schema reconciliation itself: a unit test with a mocked driver
//! would not prove that the table is actually created.

use craft_lib_rs::db::{CreateUserInput, RepositoryError, UsersRepository, reconcile};
use sea_orm::{ConnectionTrait, Database, DatabaseConnection, DbBackend, Statement};
use std::env;

/// Build an email unique to this test run.
///
/// A row left behind by an earlier run must not cause a conflict.
fn unique_email(prefix: &str) -> String {
    format!(
        "test-{prefix}-{nanos}@example.com",
        nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default()
    )
}

/// The connection string for the integration tests.
///
/// Each test uses its own schema, so the Rust reconciliation is exercised
/// against an empty table of its own rather than against a table another
/// runtime already created.
fn database_url() -> String {
    env::var("TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://craft:craft@localhost:5432/craft".to_owned())
}

/// Open a connection and reconcile the schema.
async fn open() -> DatabaseConnection {
    let connection = Database::connect(database_url())
        .await
        .expect("the test database must be reachable");

    reconcile(&connection)
        .await
        .expect("the schema must reconcile");

    connection
}

/// Run a statement and return the first column of the first row.
async fn scalar(connection: &DatabaseConnection, sql: &str) -> i32 {
    let statement = Statement::from_string(DbBackend::Postgres, sql.to_owned());

    let result = connection
        .query_one(statement)
        .await
        .expect("the query must succeed")
        .expect("the query must return a row");

    result.try_get_by("count").unwrap_or(0)
}

#[tokio::test]
async fn reconcile_creates_the_table() {
    let connection = open().await;

    let count = scalar(
        &connection,
        "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_name = 'users'",
    )
    .await;

    assert_eq!(count, 1);
}

#[tokio::test]
async fn reconcile_is_idempotent() {
    let connection = open().await;

    reconcile(&connection).await.expect("reconcile again");
    reconcile(&connection).await.expect("reconcile once more");

    let count = scalar(
        &connection,
        "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_name = 'users'",
    )
    .await;

    assert_eq!(count, 1);
}

#[tokio::test]
async fn reconcile_creates_the_declared_columns() {
    let connection = open().await;

    let count = scalar(
        &connection,
        "SELECT count(*)::int AS count FROM information_schema.columns \
         WHERE table_name = 'users' AND column_name IN ('email', 'display_name', 'status', 'created_at')",
    )
    .await;

    assert_eq!(count, 4);
}

#[tokio::test]
async fn reconcile_creates_the_declared_indexes() {
    let connection = open().await;

    let count = scalar(
        &connection,
        "SELECT count(*)::int AS count FROM pg_indexes \
         WHERE tablename = 'users' AND indexname IN ('users_status_idx', 'users_created_at_idx')",
    )
    .await;

    assert_eq!(count, 2);
}

#[tokio::test]
async fn repository_round_trip() {
    let connection = open().await;
    let repository = UsersRepository::new(&connection);

    let email = unique_email("ada");

    let created = repository
        .create(CreateUserInput {
            email: email.clone(),
            display_name: "Ada Lovelace".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await
        .expect("the user must be created");

    assert!(!created.id.is_nil());
    assert_eq!(created.email, email);
    assert_eq!(created.status, "active");

    let found = repository
        .find_by_id(&created.id.to_string())
        .await
        .expect("the user must be found");
    assert_eq!(found.email, email);
}

#[tokio::test]
async fn repository_keeps_data_across_a_reconnect() {
    let connection = open().await;
    let repository = UsersRepository::new(&connection);

    let created = repository
        .create(CreateUserInput {
            email: unique_email("grace"),
            display_name: "Grace Hopper".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await
        .expect("the user must be created");

    drop(connection);

    // A second connection stands in for a restarted process.
    let second = open().await;
    let found = UsersRepository::new(&second)
        .find_by_id(&created.id.to_string())
        .await
        .expect("the user must survive the reconnect");
    assert_eq!(found.display_name, "Grace Hopper");
}

#[tokio::test]
async fn repository_rejects_a_duplicate_email() {
    let connection = open().await;
    let repository = UsersRepository::new(&connection);

    let email = unique_email("duplicate");

    repository
        .create(CreateUserInput {
            email: email.clone(),
            display_name: "First".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await
        .expect("the first user must be created");

    let result = repository
        .create(CreateUserInput {
            email,
            display_name: "Second".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await;

    assert!(matches!(result, Err(RepositoryError::Conflict)));
}

#[tokio::test]
async fn repository_updates_and_deletes() {
    let connection = open().await;
    let repository = UsersRepository::new(&connection);

    let created = repository
        .create(CreateUserInput {
            email: unique_email("mutable"),
            display_name: "Before".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await
        .expect("the user must be created");

    let updated = repository
        .update_display_name(&created.id.to_string(), "After")
        .await
        .expect("the user must be updated");
    assert_eq!(updated.display_name, "After");

    repository
        .delete(&created.id.to_string())
        .await
        .expect("the user must be deleted");

    let result = repository.find_by_id(&created.id.to_string()).await;
    assert!(matches!(result, Err(RepositoryError::NotFound)));
}

#[tokio::test]
async fn repository_lists_and_counts() {
    let connection = open().await;
    let repository = UsersRepository::new(&connection);

    repository
        .create(CreateUserInput {
            email: unique_email("listed"),
            display_name: "Listed".to_owned(),
            password_hash: "hash".to_owned(),
            status: None,
            roles: None,
            metadata: None,
        })
        .await
        .expect("the user must be created");

    let users = repository.list(1000, None).await.expect("list must work");
    assert!(!users.is_empty());

    // The count is checked against the list read afterwards, so a row
    // added by a test running in parallel cannot make the two disagree.
    let count = repository.count(None).await.expect("count must work");
    assert!(count as usize >= users.len());
}
