//! HTTP surface for the Craft Rust services.

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};

use crate::auth::{AuthFailureReason, AuthGuard, GuardResult};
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

/// Build the router with the authentication middleware applied.
///
/// Every route except the probes requires a valid access token, and the
/// scopes the route needs are checked before the handler runs.
pub fn authenticated_router(state: AppState, guard: AuthGuard) -> Router {
    let open = Router::new()
        .route("/healthz", get(liveness))
        .route("/readyz", get(readiness))
        .with_state(state.clone());

    let protected = Router::new()
        .route("/v1/users", post(create_user).get(list_users))
        .route("/v1/users/{id}", get(get_user).delete(delete_user))
        .route_layer(axum::middleware::from_fn_with_state(
            guard,
            |State(mut guard): axum::extract::State<AuthGuard>,
             request: axum::extract::Request,
             next: axum::middleware::Next| async move {
                let method = request.method().as_str().to_owned();
                let path = request.uri().path().to_owned();

                let header = request
                    .headers()
                    .get("authorization")
                    .and_then(|value| value.to_str().ok());

                match guard.authenticate(header, &method, &path).await {
                    GuardResult::Allowed { .. } => next.run(request).await,
                    GuardResult::RateLimited { rate_limit } => {
                        let seconds = rate_limit.retry_after_ms / 1000 + 1;

                        json_response(
                            axum::http::StatusCode::TOO_MANY_REQUESTS,
                            &serde_json::json!({
                                "statusCode": 429,
                                "code": "rate_limited",
                                "message": "The request rate limit has been exceeded.",
                                "retryAfterSeconds": seconds,
                            }),
                            &[("retry-after", seconds.to_string())],
                        )
                    }
                    GuardResult::Refused(failure) => {
                        let status = if failure.reason == AuthFailureReason::InsufficientScope {
                            axum::http::StatusCode::FORBIDDEN
                        } else {
                            axum::http::StatusCode::UNAUTHORIZED
                        };

                        json_response(
                            status,
                            &serde_json::json!({
                                "statusCode": status.as_u16(),
                                "code": failure.reason.as_str(),
                                "message": failure.message,
                            }),
                            &[],
                        )
                    }
                }
            },
        ))
        .with_state(state);

    open.merge(protected)
}

/// Build a JSON response.
fn json_response(
    status: axum::http::StatusCode,
    body: &serde_json::Value,
    headers: &[(&str, String)],
) -> axum::response::Response {
    let mut response = axum::response::Response::builder()
        .status(status)
        .header("content-type", "application/json");

    for (name, value) in headers {
        response = response.header(*name, value);
    }

    response
        .body(axum::body::Body::from(body.to_string()))
        .unwrap_or_else(|_| axum::response::Response::new(axum::body::Body::empty()))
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
