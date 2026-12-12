//! Core domain types shared across the Rust services.

use serde::{Deserialize, Serialize};

/// Health state of the service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum HealthStatus {
    /// The service is able to serve traffic.
    Serving,
    /// The service is running but with degraded dependencies.
    Degraded,
    /// The service cannot serve traffic.
    NotServing,
}

/// Health payload returned by the probe endpoints.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Health {
    /// Overall health state.
    pub status: HealthStatus,
    /// Service name.
    pub service: String,
    /// Service version.
    pub version: String,
    /// Per-dependency readiness results.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checks: Option<std::collections::BTreeMap<String, String>>,
}

/// A user of the platform.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    /// Unique identifier.
    pub id: String,
    /// Email address.
    pub email: String,
    /// Human-readable name.
    pub display_name: String,
    /// Account status.
    pub status: String,
    /// Creation timestamp in RFC 3339 format.
    pub created_at: String,
    /// Last update timestamp in RFC 3339 format.
    pub updated_at: String,
}

/// Payload accepted when creating a user.
///
/// Fields are optional at the deserialization layer so that a missing
/// value produces a `400 VALIDATION_FAILED` from the handler rather than
/// axum's generic `422 Unprocessable Entity`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateUserRequest {
    /// Email address.
    pub email: Option<String>,
    /// Human-readable name.
    pub display_name: Option<String>,
}

/// Canonical error envelope returned by the API.
#[derive(Debug, Clone, Serialize)]
pub struct ErrorResponse {
    /// Stable, machine-readable error code.
    pub code: String,
    /// Human-readable message.
    pub message: String,
    /// Correlation id for log and trace lookup.
    pub request_id: String,
}
