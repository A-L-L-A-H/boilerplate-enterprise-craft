# syntax=docker/dockerfile:1.7

# --- Build stage ------------------------------------------------------------
FROM golang:1.27.5-bookworm AS builder

WORKDIR /src

COPY apps/api-go/go.mod apps/api-go/go.sum ./
RUN go mod download

COPY apps/api-go/ ./

# Static binary so the runtime stage needs no libc.
RUN CGO_ENABLED=0 GOOS=linux go build \
    -trimpath \
    -ldflags="-s -w" \
    -o /out/api-go ./cmd/api-go

# --- Runtime stage ----------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot

LABEL org.opencontainers.image.title="craft/api-go" \
      org.opencontainers.image.source="https://github.com/craft/mono" \
      org.opencontainers.image.licenses="UNLICENSED" \
      org.opencontainers.image.description="Craft Go API service"

ENV PORT=8081 \
    HOST=0.0.0.0

COPY --from=builder /out/api-go /app/api-go

USER nonroot:nonroot

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["/app/api-go", "--healthcheck"]

ENTRYPOINT ["/app/api-go"]
