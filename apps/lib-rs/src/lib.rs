//! Craft core library.
//!
//! Provides the shared domain types and the HTTP surface used by the Rust
//! services in the monorepo. The library is deliberately framework-light so
//! it can be embedded in binaries, CLIs or WASM targets.

pub mod domain;
pub mod http;
pub mod telemetry;

pub use domain::{ErrorResponse, Health, HealthStatus, User};
pub use http::{AppState, router};
