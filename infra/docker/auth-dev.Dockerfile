# syntax=docker/dockerfile:1.7

# --- Build stage ------------------------------------------------------------
FROM node:26.15.0-bookworm-slim AS builder

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ts-config/package.json packages/ts-config/
COPY packages/auth-core/package.json packages/auth-core/
COPY packages/module-manifest/package.json packages/module-manifest/
COPY packages/module-sdk/package.json packages/module-sdk/
COPY packages/db-contracts/package.json packages/db-contracts/
COPY packages/ts-utils/package.json packages/ts-utils/
COPY packages/ts-logging/package.json packages/ts-logging/
COPY apps/api-ts/package.json apps/api-ts/

RUN npm install --global pnpm@12.29.0 \
    && pnpm install --frozen-lockfile --ignore-scripts

COPY packages/ packages/
COPY apps/auth-dev/ apps/auth-dev/

RUN pnpm --filter @craft/auth-core build

# --- Runtime stage ----------------------------------------------------------
FROM node:26.15.0-bookworm-slim AS runtime

LABEL org.opencontainers.image.title="craft/auth-dev" \
      org.opencontainers.image.source="https://github.com/craft/mono" \
      org.opencontainers.image.licenses="UNLICENSED" \
      org.opencontainers.image.description="Craft development identity provider"

ENV NODE_ENV=production \
    AUTH_PORT=8085 \
    AUTH_HOST=0.0.0.0 \
    AUTH_LOCAL_KEY_PATH=/etc/craft/auth/local-key.json

RUN groupadd --system --gid 1001 craft \
    && useradd --system --uid 1001 --gid craft --home-dir /app craft \
    && mkdir -p /etc/craft/auth && chown -R craft:craft /etc/craft/auth

WORKDIR /app

COPY --from=builder --chown=craft:craft /workspace/node_modules ./node_modules
COPY --from=builder --chown=craft:craft /workspace/packages/auth-core/dist ./packages/auth-core/dist
COPY --from=builder --chown=craft:craft /workspace/packages/auth-core/package.json ./packages/auth-core/package.json
COPY --from=builder --chown=craft:craft /workspace/apps/auth-dev/server.mjs ./server.mjs

# The identity provider needs the signing library on its own, so it is
# installed here rather than taken from the workspace.
RUN npm install --global --omit=dev jose@6.3.1 \
    && npm cache clean --force \
    && ln -sf /usr/local/lib/node_modules/jose /app/node_modules/jose

USER craft

EXPOSE 8085

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8085/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "server.mjs"]
