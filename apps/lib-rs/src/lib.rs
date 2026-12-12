//! Craft core library.
//!
//! Provides the shared domain types, the HTTP surface and the module
//! contract used by the Rust services in the monorepo. The library is
//! deliberately framework-light so it can be embedded in binaries, CLIs
//! or WASM targets.

pub mod auth;
pub mod db;
pub mod domain;
pub mod http;
pub mod module;
pub mod telemetry;

pub use auth::{
    AccessTokenClaims, AuthConfig, AuthFailure, AuthFailureReason, AuthGuard, AuthResult,
    GuardResult, RateLimiter, TokenVerifier,
};
pub use domain::{ErrorResponse, Health, HealthStatus, User};
pub use http::{AppState, authenticated_router, router};
pub use module::{
    Capability, ConfigKey, ConfigType, Definition, Handler, Manifest, ManifestError, ModuleContext,
    Principal, Registry, RegistryError, Request, Response, parse_manifest,
};
