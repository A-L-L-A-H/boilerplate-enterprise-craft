//! HTTP surface for the Craft Rust services.

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};

use crate::domain::{CreateUserRequest, ErrorResponse, Health, HealthStatus, User};

/// Shared state passed to every handler.
#[derive(Clone)]
pub struct AppState {
    /// Service name reported by the probe endpoints.
    pub service_name: String,
    /// Service version reported by the probe endpoints.
    pub service_version: String,
}

/// Build the HTTP router with all routes mounted.
///
/// The router is framework-agnostic and can be served by axum, tower or
/// embedded in a test harness.
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(liveness))
        .route("/readyz", get(readiness))
        .route("/v1/users", post(create_user).get(list_users))
        .route("/v1/users/{id}", get(get_user).delete(delete_user))
        .with_state(state)
}

async fn liveness(State(state): State<AppState>) -> Json<Health> {
    Json(Health {
        status: HealthStatus::Serving,
        service: state.service_name,
        version: state.service_version,
        checks: None,
    })
}

async fn readiness(State(state): State<AppState>) -> Json<Health> {
    Json(Health {
        status: HealthStatus::Serving,
        service: state.service_name,
        version: state.service_version,
        checks: Some(Default::default()),
    })
}

async fn create_user(
    State(_state): State<AppState>,
    Json(request): Json<CreateUserRequest>,
) -> Result<(StatusCode, Json<User>), (StatusCode, Json<ErrorResponse>)> {
    let email = request.email.unwrap_or_default();
    let display_name = request.display_name.unwrap_or_default();
    if email.is_empty() || display_name.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(ErrorResponse {
                code: "VALIDATION_FAILED".to_owned(),
                message: "email and displayName are required.".to_owned(),
                request_id: String::new(),
            }),
        ));
    }

    let now = chrono::Utc::now().to_rfc3339();
    let user = User {
        id: uuid::Uuid::new_v4().to_string(),
        email,
        display_name,
        status: "active".to_owned(),
        created_at: now.clone(),
        updated_at: now,
    };

    Ok((StatusCode::CREATED, Json(user)))
}

async fn list_users(State(_state): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "users": [],
        "pagination": { "totalSize": 0 },
    }))
}

async fn get_user(
    State(_state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<User>, (StatusCode, Json<ErrorResponse>)> {
    Err((
        StatusCode::NOT_FOUND,
        Json(ErrorResponse {
            code: "USER_NOT_FOUND".to_owned(),
            message: format!("No user with id {id}."),
            request_id: String::new(),
        }),
    ))
}

async fn delete_user(
    State(_state): State<AppState>,
    Path(_id): Path<String>,
) -> Result<StatusCode, (StatusCode, Json<ErrorResponse>)> {
    Err((
        StatusCode::NOT_FOUND,
        Json(ErrorResponse {
            code: "USER_NOT_FOUND".to_owned(),
            message: "No user with that id.".to_owned(),
            request_id: String::new(),
        }),
    ))
}
