//! Binary entrypoint for the Craft Rust service.

use anyhow::Context;
use craft_lib_rs::{AppState, router, telemetry};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let service_name = std::env::var("SERVICE_NAME").unwrap_or_else(|_| "lib-rs".to_owned());
    let service_version = std::env::var("SERVICE_VERSION").unwrap_or_else(|_| "0.1.0".to_owned());
    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_owned());
    let port: u16 = std::env::var("PORT")
        .unwrap_or_else(|_| "8083".to_owned())
        .parse()
        .context("PORT must be a valid u16")?;

    telemetry::init_tracing(&service_name);

    let state = AppState {
        service_name: service_name.clone(),
        service_version: service_version.clone(),
    };

    let listener = tokio::net::TcpListener::bind((host.as_str(), port))
        .await
        .with_context(|| format!("failed to bind {host}:{port}"))?;

    tracing::info!(
        address = %format!("{host}:{port}"),
        service = %service_name,
        version = %service_version,
        "craft-lib-rs listening"
    );

    axum::serve(listener, router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("http server failed")?;

    Ok(())
}

/// Resolve when the process receives SIGINT or SIGTERM.
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => tracing::error!(%error, "failed to install SIGTERM handler"),
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => tracing::info!("SIGINT received, shutting down"),
        () = terminate => tracing::info!("SIGTERM received, shutting down"),
    }
}
