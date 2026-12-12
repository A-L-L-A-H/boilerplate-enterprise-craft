# craft-worker-py

Craft Python background worker service.

## Stack

- Python 3.15 (managed by [uv](https://docs.astral.sh/uv/))
- FastAPI 0.168 + Uvicorn
- OpenTelemetry (traces + auto-instrumentation)
- structlog for structured JSON logging
- pytest + ruff

## Commands

```bash
uv sync              # install dependencies
uv run pytest        # run tests
uv run ruff check .  # lint
uv run ruff format . # format
uv run python -m craft_worker.main   # run locally
```

## Endpoints

| Method | Path          | Description       |
| ------ | ------------- | ----------------- |
| GET    | `/healthz`    | Liveness probe    |
| GET    | `/readyz`     | Readiness probe   |
| GET    | `/v1/workers` | List worker pools |

## Configuration

All configuration comes from the environment; see `src/craft_worker/config.py`
for the validated contract.

| Variable                      | Default            | Description                        |
| ----------------------------- | ------------------ | ---------------------------------- |
| `SERVICE_NAME`                | `worker-py`        | Service name reported to telemetry |
| `SERVICE_VERSION`             | `0.0.0`            | Service version                    |
| `DEPLOYMENT_ENVIRONMENT`      | `local`            | Deployment environment             |
| `LOG_LEVEL`                   | `info`             | Minimum log level                  |
| `HOST` / `PORT`               | `0.0.0.0` / `8082` | Listen address                     |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset              | OTLP collector base URL            |
