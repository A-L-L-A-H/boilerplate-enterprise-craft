# syntax=docker/dockerfile:1.7

# --- Build stage ------------------------------------------------------------
FROM python:3.15-slim-bookworm AS builder

COPY --from=ghcr.io/astral-sh/uv:0.13.15 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /src

# Only the dependencies are installed here, so the layer is cached across
# source changes. The project itself is made importable through PYTHONPATH
# in the runtime stage, which keeps the image free of build tooling.
COPY apps/worker-py/pyproject.toml apps/worker-py/uv.lock apps/worker-py/.python-version ./
COPY apps/worker-py/README.md ./
RUN uv sync --frozen --no-install-project --no-dev

# --- Runtime stage ----------------------------------------------------------
FROM python:3.15-slim-bookworm AS runtime

LABEL org.opencontainers.image.title="craft/worker-py" \
      org.opencontainers.image.source="https://github.com/craft/mono" \
      org.opencontainers.image.licenses="UNLICENSED" \
      org.opencontainers.image.description="Craft Python background worker"

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app/src \
    PATH="/app/.venv/bin:$PATH" \
    SERVICE_NAME=worker-py \
    SERVICE_VERSION=0.1.0 \
    DEPLOYMENT_ENVIRONMENT=production \
    PORT=8082 \
    HOST=0.0.0.0

RUN groupadd --system --gid 1001 craft \
    && useradd --system --uid 1001 --gid craft --home-dir /app craft

WORKDIR /app

COPY --from=builder --chown=craft:craft /src/.venv /app/.venv
COPY --from=builder --chown=craft:craft /src/pyproject.toml ./pyproject.toml
COPY --chown=craft:craft apps/worker-py/src ./src

USER craft

EXPOSE 8082

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8082/healthz', timeout=3).status == 200 else 1)"]

CMD ["python", "-m", "craft_worker.main"]
