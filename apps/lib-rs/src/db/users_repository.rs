//! The user repository.
//!
//! Every query is built by the ORM, so values are parameterised and SQL
//! injection is structurally impossible.

use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect,
};

use crate::db::entities_generated::users::{ActiveModel, Column, Entity, Model};

/// The public representation of a user.
#[derive(Debug, Clone, PartialEq)]
pub struct UserRecord {
    /// Unique identifier.
    pub id: uuid::Uuid,
    /// Login address.
    pub email: String,
    /// Human-readable name.
    pub display_name: String,
    /// Account status.
    pub status: String,
    /// Roles held by the user.
    pub roles: Option<serde_json::Value>,
    /// Free-form attributes.
    pub metadata: Option<serde_json::Value>,
    /// Creation timestamp.
    pub created_at: chrono::DateTime<chrono::FixedOffset>,
    /// Last update timestamp.
    pub updated_at: chrono::DateTime<chrono::FixedOffset>,
}

/// The input for creating a user.
#[derive(Debug, Clone)]
pub struct CreateUserInput {
    /// Login address.
    pub email: String,
    /// Human-readable name.
    pub display_name: String,
    /// The Argon2 hash of the user's password.
    pub password_hash: String,
    /// Account status.
    pub status: Option<String>,
    /// Roles held by the user.
    pub roles: Option<serde_json::Value>,
    /// Free-form attributes.
    pub metadata: Option<serde_json::Value>,
}

/// The errors the repository can return.
#[derive(Debug, thiserror::Error)]
pub enum RepositoryError {
    /// The user does not exist.
    #[error("user not found")]
    NotFound,
    /// A uniqueness constraint was violated.
    #[error("user already exists")]
    Conflict,
    /// The database returned an error.
    #[error("database error: {0}")]
    Database(#[from] sea_orm::DbErr),
}

/// Reads and writes users.
pub struct UsersRepository<'a> {
    connection: &'a DatabaseConnection,
}

impl<'a> UsersRepository<'a> {
    /// Build a repository over the given connection.
    pub fn new(connection: &'a DatabaseConnection) -> Self {
        Self { connection }
    }

    /// Create a user.
    ///
    /// # Errors
    ///
    /// Returns a conflict error when the email is already in use.
    pub async fn create(&self, input: CreateUserInput) -> Result<UserRecord, RepositoryError> {
        let now = chrono::Utc::now().fixed_offset();

        let model = ActiveModel {
            id: Set(uuid::Uuid::new_v4()),
            email: Set(input.email),
            display_name: Set(input.display_name),
            password_hash: Set(input.password_hash),
            status: Set(input.status.unwrap_or_else(|| "active".to_owned())),
            roles: Set(input.roles),
            metadata: Set(input.metadata),
            created_at: Set(now),
            updated_at: Set(now),
        }
        .insert(self.connection)
        .await
        .map_err(|error| match error {
            sea_orm::DbErr::Query(_) => RepositoryError::Conflict,
            other => RepositoryError::Database(other),
        })?;

        Ok(to_record(model))
    }

    /// Fetch a user by id.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the user does not exist.
    pub async fn find_by_id(&self, id: &str) -> Result<UserRecord, RepositoryError> {
        let parsed = uuid::Uuid::parse_str(id).map_err(|_| RepositoryError::NotFound)?;

        let model = Entity::find_by_id(parsed)
            .one(self.connection)
            .await?
            .ok_or(RepositoryError::NotFound)?;

        Ok(to_record(model))
    }

    /// Fetch a user by email.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the user does not exist.
    pub async fn find_by_email(&self, email: &str) -> Result<UserRecord, RepositoryError> {
        let model = Entity::find()
            .filter(Column::Email.eq(email.to_owned()))
            .one(self.connection)
            .await?
            .ok_or(RepositoryError::NotFound)?;

        Ok(to_record(model))
    }

    /// List users, optionally filtered by status.
    ///
    /// # Errors
    ///
    /// Returns an error when the database rejects the query.
    pub async fn list(
        &self,
        limit: u64,
        status: Option<&str>,
    ) -> Result<Vec<UserRecord>, RepositoryError> {
        let mut query = Entity::find();

        if let Some(status) = status {
            query = query.filter(Column::Status.eq(status.to_owned()));
        }

        let models = query
            .order_by_asc(Column::CreatedAt)
            .limit(limit)
            .all(self.connection)
            .await?;

        Ok(models.into_iter().map(to_record).collect())
    }

    /// Update a user's display name.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the user does not exist.
    pub async fn update_display_name(
        &self,
        id: &str,
        display_name: &str,
    ) -> Result<UserRecord, RepositoryError> {
        let parsed = uuid::Uuid::parse_str(id).map_err(|_| RepositoryError::NotFound)?;

        let model = Entity::update_many()
            .col_expr(
                Column::DisplayName,
                sea_orm::sea_query::Expr::value(display_name.to_owned()),
            )
            .filter(Column::Id.eq(parsed))
            .exec(self.connection)
            .await?;

        if model.rows_affected == 0 {
            return Err(RepositoryError::NotFound);
        }

        self.find_by_id(id).await
    }

    /// Delete a user.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the user does not exist.
    pub async fn delete(&self, id: &str) -> Result<(), RepositoryError> {
        let parsed = uuid::Uuid::parse_str(id).map_err(|_| RepositoryError::NotFound)?;

        let result = Entity::delete_many()
            .filter(Column::Id.eq(parsed))
            .exec(self.connection)
            .await?;

        if result.rows_affected == 0 {
            return Err(RepositoryError::NotFound);
        }

        Ok(())
    }

    /// Count the users, optionally filtered by status.
    ///
    /// # Errors
    ///
    /// Returns an error when the database rejects the query.
    pub async fn count(&self, status: Option<&str>) -> Result<u64, RepositoryError> {
        let mut query = Entity::find();

        if let Some(status) = status {
            query = query.filter(Column::Status.eq(status.to_owned()));
        }

        Ok(query.count(self.connection).await?)
    }
}

/// Map an entity to the public shape.
fn to_record(model: Model) -> UserRecord {
    UserRecord {
        id: model.id,
        email: model.email,
        display_name: model.display_name,
        status: model.status,
        roles: model.roles,
        metadata: model.metadata,
        created_at: model.created_at,
        updated_at: model.updated_at,
    }
}
