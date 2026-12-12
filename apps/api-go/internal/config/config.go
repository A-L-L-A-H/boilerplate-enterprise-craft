// Package config loads and validates runtime configuration for api-go.
//
// Configuration is read once at boot and validated eagerly so that a
// misconfigured deployment fails fast instead of surfacing as a runtime
// error under load.
package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

// Config is the fully validated runtime configuration for api-go.
type Config struct {
	ServiceName           string
	ServiceVersion        string
	DeploymentEnvironment string
	LogLevel              string
	Host                  string
	Port                  int
	OTLPEndpoint          string
	DatabaseURL           string
	RedisURL              string
}

// Load reads configuration from the environment and returns a validated
// Config, or an error describing every problem found.
func Load() (Config, error) {
	cfg := Config{
		ServiceName:           envOrDefault("SERVICE_NAME", "api-go"),
		ServiceVersion:        envOrDefault("SERVICE_VERSION", "0.0.0"),
		DeploymentEnvironment: envOrDefault("DEPLOYMENT_ENVIRONMENT", "local"),
		LogLevel:              envOrDefault("LOG_LEVEL", "info"),
		Host:                  envOrDefault("HOST", "0.0.0.0"),
		OTLPEndpoint:          os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"),
		DatabaseURL:           os.Getenv("DATABASE_URL"),
		RedisURL:              os.Getenv("REDIS_URL"),
	}

	port, err := strconv.Atoi(envOrDefault("PORT", "8081"))
	if err != nil {
		return Config{}, fmt.Errorf("PORT must be an integer: %w", err)
	}
	if port < 1 || port > 65535 {
		return Config{}, fmt.Errorf("PORT must be between 1 and 65535, got %d", port)
	}
	cfg.Port = port

	if cfg.ServiceName == "" {
		return Config{}, fmt.Errorf("SERVICE_NAME must not be empty")
	}
	if cfg.ServiceVersion == "" {
		return Config{}, fmt.Errorf("SERVICE_VERSION must not be empty")
	}

	return cfg, nil
}

// Address returns the listen address for the HTTP server.
func (c Config) Address() string {
	return fmt.Sprintf("%s:%d", c.Host, c.Port)
}

// IsProduction reports whether the service runs in a production environment.
func (c Config) IsProduction() bool {
	return strings.EqualFold(c.DeploymentEnvironment, "production")
}

func envOrDefault(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok && value != "" {
		return value
	}
	return fallback
}
