# syntax=docker/dockerfile:1.7

# --- Build stage ------------------------------------------------------------
FROM node:26.15.0-bookworm-slim AS builder

ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
ENV CI=true

# Node 26 no longer ships corepack, so pnpm is installed directly.
RUN npm install --global pnpm@12.29.0

WORKDIR /workspace

# Install dependencies first so the layer is cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages/ts-config/package.json packages/ts-config/
COPY packages/ts-utils/package.json packages/ts-utils/
COPY packages/ts-logging/package.json packages/ts-logging/
COPY apps/api-ts/package.json apps/api-ts/

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY packages/ packages/
COPY apps/api-ts/ apps/api-ts/

RUN pnpm --filter @craft/api-ts... build

# Prune to production dependencies only.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @craft/api-ts --prod deploy /out

# --- Runtime stage ----------------------------------------------------------
FROM node:26.15.0-bookworm-slim AS runtime

LABEL org.opencontainers.image.title="craft/api-ts" \
      org.opencontainers.image.source="https://github.com/craft/mono" \
      org.opencontainers.image.licenses="UNLICENSED" \
      org.opencontainers.image.description="Craft TypeScript API service"

ENV NODE_ENV=production \
    SERVICE_NAME=api-ts \
    SERVICE_VERSION=0.1.0 \
    DEPLOYMENT_ENVIRONMENT=production \
    PORT=8090 \
    HOST=0.0.0.0 \
    NODE_OPTIONS="--enable-source-maps"

RUN groupadd --system --gid 1001 craft \
    && useradd --system --uid 1001 --gid craft --home-dir /app craft

WORKDIR /app

COPY --from=builder --chown=craft:craft /out ./
COPY --from=builder --chown=craft:craft /workspace/apps/api-ts/dist ./dist
COPY --from=builder --chown=craft:craft /workspace/apps/api-ts/package.json ./package.json

USER craft

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
