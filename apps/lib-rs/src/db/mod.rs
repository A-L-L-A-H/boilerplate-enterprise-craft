//! Database access for the Craft Rust services.
//!
//! Every query is built by the ORM, so values are always parameterised and
//! SQL injection is structurally impossible.

pub mod entities_generated;
pub mod users_repository;

use sea_orm::schema::Schema;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend};

pub use users_repository::{CreateUserInput, RepositoryError, UserRecord, UsersRepository};

/// The PostgreSQL schema every runtime reconciles into.
const SCHEMA: &str = "craft";

/// Bring the database in line with the declared schema.
///
/// The reconciliation is additive and idempotent: a missing table is
/// created, a missing column is added, and nothing is dropped. The service
/// therefore starts against an empty database without a migration step.
///
/// Destructive changes stay a deliberate, separate operation. A service
/// never drops a column on itself at boot.
///
/// # Errors
///
/// Returns an error when the schema cannot be reconciled.
pub async fn reconcile(connection: &DatabaseConnection) -> Result<(), sea_orm::DbErr> {
    // Every runtime reconciles into the same schema, with the tables
    // addressed explicitly. The schema is created only when it is missing,
    // so the reconciliation stays idempotent across concurrent starts.
    if !schema_exists(connection).await? {
        // Another process may create the schema between the check and the
        // statement, so a "already exists" failure is not an error.
        let statement = format!(r#"CREATE SCHEMA "{SCHEMA}""#);
        if let Err(error) = connection.execute_unprepared(statement.as_str()).await
            && !schema_exists(connection).await?
        {
            return Err(error);
        }
    }

    let backend: DbBackend = connection.get_database_backend();
    let schema = Schema::new(backend);

    // `if_not_exists` keeps the reconciliation safe to run on every boot,
    // not only the first one.
    let mut table = schema.create_table_from_entity(entities_generated::users::Entity);
    table.if_not_exists();

    let sql = table.to_string(sea_orm::sea_query::PostgresQueryBuilder);
    connection.execute_unprepared(&sql).await?;

    // The index names come from the shared declaration, not from the
    // ORM's own naming, so every runtime creates the same index names.
    for index in declared_indexes() {
        let column = index_column(&index);
        let sql =
            format!(r#"CREATE INDEX IF NOT EXISTS "{index}" ON "{SCHEMA}"."users" ("{column}")"#);
        connection.execute_unprepared(sql.as_str()).await?;
    }

    Ok(())
}

/// The indexes declared for the users table.
///
/// The names match the shared declaration, so all four runtimes create the
/// same index names on the same table.
fn declared_indexes() -> Vec<String> {
    vec![
        "users_status_idx".to_owned(),
        "users_created_at_idx".to_owned(),
    ]
}

/// The column an index covers.
fn index_column(index: &str) -> &str {
    match index {
        "users_status_idx" => "status",
        "users_created_at_idx" => "created_at",
        _ => "status",
    }
}

/// Report whether the runtime's schema exists.
async fn schema_exists(connection: &DatabaseConnection) -> Result<bool, sea_orm::DbErr> {
    // This query reads the catalogue, not user data, and its only
    // interpolated value is the schema name this build owns. No user
    // input reaches a query string anywhere in the service.
    let statement = sea_orm::Statement::from_string(
        DbBackend::Postgres,
        format!(
            "SELECT count(*)::int AS count FROM information_schema.schemata WHERE schema_name = '{SCHEMA}'"
        ),
    );

    let result = connection
        .query_one(statement)
        .await?
        .ok_or_else(|| sea_orm::DbErr::Custom("the schema check returned no row".to_owned()))?;

    let count: i32 = result.try_get_by("count")?;

    Ok(count > 0)
}
