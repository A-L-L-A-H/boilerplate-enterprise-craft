//! Integration tests for the Craft Rust HTTP surface.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use craft_lib_rs::{AppState, router};
use tower::ServiceExt;

fn test_router() -> axum::Router {
    router(AppState {
        service_name: "lib-rs".to_owned(),
        service_version: "test".to_owned(),
    })
}

#[tokio::test]
async fn liveness_reports_serving() {
    let response = test_router()
        .oneshot(Request::get("/healthz").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);

    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(payload["status"], "SERVING");
    assert_eq!(payload["service"], "lib-rs");
}

#[tokio::test]
async fn readiness_reports_serving() {
    let response = test_router()
        .oneshot(Request::get("/readyz").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn create_user_returns_created_user() {
    let payload = serde_json::json!({
        "email": "ada@example.com",
        "displayName": "Ada"
    });

    let response = test_router()
        .oneshot(
            Request::post("/v1/users")
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::CREATED);

    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let user: serde_json::Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(user["email"], "ada@example.com");
    assert_eq!(user["displayName"], "Ada");
    assert_eq!(user["status"], "active");
    assert!(!user["id"].as_str().unwrap().is_empty());
}

#[tokio::test]
async fn create_user_rejects_missing_fields() {
    let response = test_router()
        .oneshot(
            Request::post("/v1/users")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"email":"only@email.com"}"#))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn get_unknown_user_returns_not_found() {
    let response = test_router()
        .oneshot(
            Request::get("/v1/users/missing")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn list_users_returns_envelope() {
    let response = test_router()
        .oneshot(Request::get("/v1/users").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);

    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();

    assert!(payload["users"].is_array());
    assert_eq!(payload["pagination"]["totalSize"], 0);
}
