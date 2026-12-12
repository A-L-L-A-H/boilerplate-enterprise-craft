# syntax=docker/dockerfile:1.7

# --- Dependency stage -------------------------------------------------------
# Resolves and compiles the dependency graph against a placeholder source
# tree, so the expensive dependency build is cached independently of the
# application sources.
FROM rust:1.100.1-bookworm AS deps

WORKDIR /src

COPY Cargo.toml Cargo.lock ./
COPY packages/auth-core/roles.json packages/auth-core/
COPY apps/lib-rs/Cargo.toml apps/lib-rs/

RUN mkdir -p apps/lib-rs/src/bin \
    && echo '' > apps/lib-rs/src/lib.rs \
    && echo 'fn main() {}' > apps/lib-rs/src/bin/craft-lib-rs.rs \
    && cargo build --release --locked -p craft-lib-rs --bin craft-lib-rs

# --- Build stage ------------------------------------------------------------
FROM rust:1.100.1-bookworm AS builder

# The runtime stage is distroless/static, so the binary is linked against
# musl and carries no dynamic dependencies. The musl toolchain is needed
# for the crates with native code.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends musl-tools \
    && rm -rf /var/lib/apt/lists/* \
    && rustup target add x86_64-unknown-linux-musl

WORKDIR /src

COPY --from=deps /src /src
COPY apps/lib-rs/ apps/lib-rs/

# The real sources replace the placeholders, so cargo rebuilds the crate
# while reusing the cached dependency artefacts.
RUN touch apps/lib-rs/src/lib.rs apps/lib-rs/src/bin/craft-lib-rs.rs \
    && cargo build --release --locked -p craft-lib-rs --bin craft-lib-rs \
    --target x86_64-unknown-linux-musl \
    && test -x target/x86_64-unknown-linux-musl/release/craft-lib-rs

# --- Runtime stage ----------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot

LABEL org.opencontainers.image.title="craft/lib-rs" \
      org.opencontainers.image.source="https://github.com/craft/mono" \
      org.opencontainers.image.licenses="UNLICENSED" \
      org.opencontainers.image.description="Craft Rust core library and service"

ENV PORT=8083 \
    HOST=0.0.0.0 \
    SERVICE_NAME=lib-rs \
    SERVICE_VERSION=0.1.0 \
    DEPLOYMENT_ENVIRONMENT=production \
    RUST_LOG=info

COPY --from=builder /src/target/x86_64-unknown-linux-musl/release/craft-lib-rs /app/craft-lib-rs

USER nonroot:nonroot

EXPOSE 8083

ENTRYPOINT ["/app/craft-lib-rs"]
