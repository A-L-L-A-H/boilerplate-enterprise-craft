"""Tests for the Craft Python worker."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from craft_worker.config import load_config
from craft_worker.main import create_app


@pytest.fixture(scope="module")
def client() -> TestClient:
    """Provide a test client bound to the worker application."""
    return TestClient(create_app())


def test_liveness_reports_serving(client: TestClient) -> None:
    response = client.get("/healthz")

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "SERVING"
    assert payload["service"] == "worker-py"


def test_readiness_reports_serving(client: TestClient) -> None:
    response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json()["status"] == "SERVING"


def test_list_workers_returns_envelope(client: TestClient) -> None:
    response = client.get("/v1/workers")

    assert response.status_code == 200
    payload = response.json()
    assert payload["workers"] == []
    assert payload["pagination"]["totalSize"] == 0


def test_load_config_uses_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("SERVICE_NAME", "SERVICE_VERSION", "PORT", "HOST"):
        monkeypatch.delenv(key, raising=False)

    config = load_config()

    assert config.service_name == "worker-py"
    assert config.port == 8082
    assert config.host == "0.0.0.0"


def test_load_config_rejects_invalid_port(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "not-a-number")

    with pytest.raises(ValueError, match="PORT must be an integer"):
        load_config()


def test_load_config_rejects_out_of_range_port(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "70000")

    with pytest.raises(ValueError, match="between 1 and 65535"):
        load_config()
