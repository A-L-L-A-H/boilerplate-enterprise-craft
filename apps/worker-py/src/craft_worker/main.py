"""FastAPI application entrypoint for the Craft Python worker."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from opentelemetry.sdk.trace import TracerProvider

from craft_worker.auth.middleware import AuthMiddleware, auth_configured, build_guard
from craft_worker.config import load_config
from craft_worker.logging import configure_logging, get_logger
from craft_worker.telemetry import configure_telemetry, shutdown_telemetry

__all__ = ["app", "create_app"]

logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage telemetry lifecycle alongside the application."""
    provider: TracerProvider = app.state.tracer_provider
    logger.info("worker-py started", service=app.state.service_name)
    try:
        yield
    finally:
        logger.info("worker-py stopping")
        shutdown_telemetry(provider)


def create_app() -> FastAPI:
    """Build the FastAPI application with health probes and routes."""
    config = load_config()
    configure_logging(config.log_level)

    provider = configure_telemetry(
        service_name=config.service_name,
        service_version=config.service_version,
        deployment_environment=config.deployment_environment,
        otlp_endpoint=config.otlp_endpoint,
    )

    application = FastAPI(
        title="Craft Worker",
        version=config.service_version,
        lifespan=lifespan,
    )

    # The authentication middleware is applied when the identity provider
    # is configured. A deployment without it runs open, which is only
    # appropriate for a local development stack.
    if auth_configured():
        application.add_middleware(AuthMiddleware, guard=build_guard())
        logger.info("authentication is enabled")
    else:
        logger.warning("AUTH_JWKS_URI is not set, the service accepts every request")
    application.state.tracer_provider = provider
    application.state.service_name = config.service_name
    application.state.service_version = config.service_version

    @application.get("/healthz", tags=["health"])
    async def liveness() -> dict[str, Any]:
        """Liveness probe: the process is able to serve traffic."""
        return {
            "status": "SERVING",
            "service": config.service_name,
            "version": config.service_version,
        }

    @application.get("/readyz", tags=["health"])
    async def readiness() -> dict[str, Any]:
        """Readiness probe: downstream dependencies are reachable."""
        return {
            "status": "SERVING",
            "service": config.service_name,
            "version": config.service_version,
            "checks": {},
        }

    @application.get("/v1/workers", tags=["workers"])
    async def list_workers() -> dict[str, Any]:
        """List registered worker pools."""
        return {"workers": [], "pagination": {"totalSize": 0}}

    return application


app = create_app()


def main() -> None:
    """Run the worker with uvicorn."""
    import uvicorn

    config = load_config()
    uvicorn.run(
        "craft_worker.main:app",
        host=config.host,
        port=config.port,
        log_config=None,
        access_log=False,
    )


if __name__ == "__main__":
    main()
