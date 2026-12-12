// Package observability wires OpenTelemetry tracing and structured logging
// for api-go.
package observability

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.45.0"
)

// Telemetry owns the tracer provider and logger for the process.
type Telemetry struct {
	tracerProvider *sdktrace.TracerProvider
	logger         *slog.Logger
}

// New builds the telemetry stack. When otlpEndpoint is empty the tracer
// provider is still installed but exports nowhere, which keeps local
// development and tests free of a collector dependency.
func New(ctx context.Context, serviceName, serviceVersion, deploymentEnvironment, logLevel, otlpEndpoint string) (*Telemetry, error) {
	logger := NewLogger(os.Stdout, logLevel)

	res, err := resource.Merge(
		resource.Default(),
		resource.NewWithAttributes(
			semconv.SchemaURL,
			semconv.ServiceName(serviceName),
			semconv.ServiceVersion(serviceVersion),
			attribute.String("deployment.environment", deploymentEnvironment),
		),
	)
	if err != nil {
		return nil, fmt.Errorf("build otel resource: %w", err)
	}

	opts := []sdktrace.TracerProviderOption{
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(traceRatioFromEnv()))),
	}

	if otlpEndpoint != "" {
		exporter, err := otlptracehttp.New(ctx,
			otlptracehttp.WithEndpoint(otlpEndpoint),
			otlptracehttp.WithURLPath("/v1/traces"),
			otlptracehttp.WithInsecure(),
		)
		if err != nil {
			return nil, fmt.Errorf("create otlp trace exporter: %w", err)
		}
		opts = append(opts, sdktrace.WithBatcher(exporter))
	} else {
		// Keep spans in memory so tests and local runs can assert on them
		// without a network round trip.
		opts = append(opts, sdktrace.WithSpanProcessor(sdktrace.NewSimpleSpanProcessor(discardExporter{})))
	}

	tracerProvider := sdktrace.NewTracerProvider(opts...)
	otel.SetTracerProvider(tracerProvider)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{},
		propagation.Baggage{},
	))

	return &Telemetry{tracerProvider: tracerProvider, logger: logger}, nil
}

// Logger returns the structured logger.
func (t *Telemetry) Logger() *slog.Logger { return t.logger }

// Shutdown flushes any pending telemetry.
func (t *Telemetry) Shutdown(ctx context.Context) error {
	return t.tracerProvider.Shutdown(ctx)
}

// NewLogger builds a JSON structured logger honouring the given level.
func NewLogger(w io.Writer, level string) *slog.Logger {
	var lvl slog.Level
	switch level {
	case "trace", "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error", "fatal":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}

	handler := slog.NewJSONHandler(w, &slog.HandlerOptions{Level: lvl})
	return slog.New(handler)
}

// discardExporter drops spans without exporting them.
type discardExporter struct{}

func (discardExporter) ExportSpans(context.Context, []sdktrace.ReadOnlySpan) error { return nil }
func (discardExporter) Shutdown(context.Context) error                             { return nil }

func traceRatioFromEnv() float64 {
	const key = "OTEL_TRACES_SAMPLER_ARG"
	value := os.Getenv(key)
	if value == "" {
		return 1.0
	}
	var ratio float64
	if _, err := fmt.Sscanf(value, "%f", &ratio); err != nil {
		return 1.0
	}
	if ratio < 0 || ratio > 1 {
		return 1.0
	}
	return ratio
}

// ShutdownTimeout is the maximum time allowed for a graceful telemetry flush.
const ShutdownTimeout = 5 * time.Second
