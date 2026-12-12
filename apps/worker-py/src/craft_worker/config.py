"""Runtime configuration for the Craft Python worker.

Configuration is read once at boot and validated eagerly so that a
misconfigured deployment fails fast instead of surfacing as a runtime
error under load.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

__all__ = ["Config", "load_config"]


@dataclass(frozen=True, slots=True)
class Config:
    """Fully validated runtime configuration."""

    service_name: str
    service_version: str
    deployment_environment: str
    log_level: str
    host: str
    port: int
    otlp_endpoint: str | None
    database_url: str | None
    redis_url: str | None

    @property
    def is_production(self) -> bool:
        """Report whether the service runs in a production environment."""
        return self.deployment_environment.lower() == "production"


def _env_or_default(key: str, fallback: str) -> str:
    value = os.environ.get(key)
    return value if value else fallback


def load_config() -> Config:
    """Read configuration from the environment and validate it.

    Raises:
        ValueError: if the environment contains an invalid value.
    """
    raw_port = _env_or_default("PORT", "8082")
    try:
        port = int(raw_port)
    except ValueError as exc:
        raise ValueError(f"PORT must be an integer, got {raw_port!r}") from exc
    if not 1 <= port <= 65535:
        raise ValueError(f"PORT must be between 1 and 65535, got {port}")

    service_name = _env_or_default("SERVICE_NAME", "worker-py")
    if not service_name:
        raise ValueError("SERVICE_NAME must not be empty")

    return Config(
        service_name=service_name,
        service_version=_env_or_default("SERVICE_VERSION", "0.0.0"),
        deployment_environment=_env_or_default("DEPLOYMENT_ENVIRONMENT", "local"),
        log_level=_env_or_default("LOG_LEVEL", "info"),
        host=_env_or_default("HOST", "0.0.0.0"),
        port=port,
        otlp_endpoint=os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT") or None,
        database_url=os.environ.get("DATABASE_URL") or None,
        redis_url=os.environ.get("REDIS_URL") or None,
    )
