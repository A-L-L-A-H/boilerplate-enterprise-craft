// Command api-go runs the Craft Go HTTP API.
package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"github.com/craft/mono/apps/api-go/internal/config"
	"github.com/craft/mono/apps/api-go/internal/httpapi"
	"github.com/craft/mono/apps/api-go/internal/observability"
	"github.com/craft/mono/apps/api-go/internal/store"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--healthcheck" {
		if err := healthcheck(); err != nil {
			fmt.Fprintf(os.Stderr, "unhealthy: %v\n", err)
			os.Exit(1)
		}
		return
	}

	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "api-go failed: %v\n", err)
		os.Exit(1)
	}
}

// healthcheck probes the local liveness endpoint and exits non-zero when
// the service is not serving. Used by the container HEALTHCHECK, which
// runs in a distroless image without a shell or curl.
func healthcheck() error {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8081"
	}

	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return fmt.Errorf("healthcheck request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck returned status %d", resp.StatusCode)
	}
	return nil
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("load config: %w", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	telemetry, err := observability.New(
		ctx,
		cfg.ServiceName,
		cfg.ServiceVersion,
		cfg.DeploymentEnvironment,
		cfg.LogLevel,
		cfg.OTLPEndpoint,
	)
	if err != nil {
		return fmt.Errorf("init telemetry: %w", err)
	}
	logger := telemetry.Logger()

	handler := httpapi.NewHandler(store.NewMemoryUsers(), logger, cfg.ServiceName, cfg.ServiceVersion)

	// The authentication middleware is applied when the identity provider
	// is configured. A deployment without it runs open, which is only
	// appropriate for a local development stack.
	var root http.Handler = handler.Router()

	if httpapi.AuthConfigured() {
		middleware, err := httpapi.NewAuthMiddleware()
		if err != nil {
			return fmt.Errorf("build the authentication middleware: %w", err)
		}

		root = httpapi.AuthenticatedRouter(handler, middleware)
		logger.Info("authentication is enabled")
	} else {
		logger.Warn("AUTH_JWKS_URI is not set, the service accepts every request")
	}

	server := &http.Server{
		Addr:              cfg.Address(),
		Handler:           otelhttp.NewHandler(root, cfg.ServiceName),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	serverErrors := make(chan error, 1)
	go func() {
		logger.Info("api-go listening",
			"address", cfg.Address(),
			"environment", cfg.DeploymentEnvironment,
			"version", cfg.ServiceVersion,
		)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- err
		}
	}()

	select {
	case err := <-serverErrors:
		return fmt.Errorf("http server: %w", err)
	case <-ctx.Done():
		logger.Info("shutdown requested")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), observability.ShutdownTimeout)
	defer cancel()

	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
	}
	if err := telemetry.Shutdown(shutdownCtx); err != nil {
		logger.Error("telemetry shutdown failed", "error", err)
	}

	logger.Info("api-go stopped")
	return nil
}
