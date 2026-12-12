"""OpenTelemetry bootstrap for the Craft Python worker."""

from __future__ import annotations

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

__all__ = ["configure_telemetry", "shutdown_telemetry"]


def configure_telemetry(
    service_name: str,
    service_version: str,
    deployment_environment: str,
    otlp_endpoint: str | None,
) -> TracerProvider:
    """Configure the global tracer provider.

    When no OTLP endpoint is configured the provider still installs a
    tracer, which keeps local development and tests free of a collector
    dependency.

    Args:
        service_name: Value reported as ``service.name``.
        service_version: Value reported as ``service.version``.
        deployment_environment: Value reported as ``deployment.environment``.
        otlp_endpoint: Base URL of the OTLP collector, if any.

    Returns:
        The configured tracer provider.
    """
    resource = Resource.create(
        {
            "service.name": service_name,
            "service.version": service_version,
            "deployment.environment": deployment_environment,
        }
    )

    provider = TracerProvider(resource=resource)
    if otlp_endpoint:
        exporter = OTLPSpanExporter(endpoint=f"{otlp_endpoint}/v1/traces")
        provider.add_span_processor(BatchSpanProcessor(exporter))

    # The OpenTelemetry API refuses to replace an active tracer provider, and
    # instrumenting twice raises a warning. Both are no-ops when the
    # application is re-created, which happens in tests.
    current = trace.get_tracer_provider()
    if not isinstance(current, TracerProvider):
        trace.set_tracer_provider(provider)

    instrumentor = FastAPIInstrumentor()
    if not instrumentor.is_instrumented_by_opentelemetry:
        instrumentor.instrument()

    return provider


def shutdown_telemetry(provider: TracerProvider | None) -> None:
    """Flush and shut down the tracer provider.

    Args:
        provider: The provider returned by :func:`configure_telemetry`.
    """
    if provider is not None:
        provider.shutdown()
