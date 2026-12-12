/**
 * The metrics the platform publishes.
 *
 * The names follow the OpenTelemetry semantic conventions, so a dashboard
 * or an alert rule works the same way across every service.
 */

/** The metric names, in the Prometheus exposition format. */
export const METRIC_NAMES = {
  /** The number of requests, by service, route and status. */
  requests: "http_requests_total",
  /** The request duration, as a histogram. */
  duration: "http_request_duration_seconds",
  /** The requests being handled right now. */
  inFlight: "http_requests_in_flight",
  /** The authentication outcomes, by reason. */
  authFailures: "auth_failures_total",
  /** The rate limited requests. */
  rateLimited: "auth_rate_limited_total",
  /** The number of database queries, by operation. */
  dbQueries: "db_queries_total",
  /** The database query duration. */
  dbDuration: "db_query_duration_seconds",
} as const;

/** The label names a metric carries. */
export const METRIC_LABELS = {
  service: "service",
  route: "route",
  method: "method",
  code: "code",
  reason: "reason",
  operation: "operation",
} as const;

/**
 * A counter that only ever goes up.
 */
class Counter {
  private readonly values = new Map<string, number>();

  /**
   * Add to the counter.
   *
   * @param labels - The label set, already joined.
   * @param amount - How much to add.
   */
  add(labels: string, amount = 1): void {
    this.values.set(labels, (this.values.get(labels) ?? 0) + amount);
  }

  /**
   * The counter's current values.
   *
   * @returns The values, keyed by label set.
   */
  snapshot(): Map<string, number> {
    return new Map(this.values);
  }
}

/**
 * A histogram of observations.
 */
class Histogram {
  private readonly bounds: number[];
  private readonly counts = new Map<string, number[]>();
  private readonly sums = new Map<string, number>();
  private readonly totals = new Map<string, number>();

  /**
   * @param bounds - The bucket boundaries, in seconds.
   */
  constructor(bounds: number[]) {
    this.bounds = [...bounds].sort((left, right) => left - right);
  }

  /**
   * Record an observation.
   *
   * @param labels - The label set, already joined.
   * @param value - The observed value.
   */
  observe(labels: string, value: number): void {
    let counts = this.counts.get(labels);
    if (!counts) {
      counts = new Array<number>(this.bounds.length + 1).fill(0);
      this.counts.set(labels, counts);
    }

    for (const [index, bound] of this.bounds.entries()) {
      if (value <= bound) counts[index] = (counts[index] ?? 0) + 1;
    }

    const last = counts.length - 1;
    counts[last] = (counts[last] ?? 0) + 1;

    this.sums.set(labels, (this.sums.get(labels) ?? 0) + value);
    this.totals.set(labels, (this.totals.get(labels) ?? 0) + 1);
  }

  /**
   * The histogram's current values.
   *
   * @returns The buckets, the sums and the totals.
   */
  snapshot(): { bounds: number[]; counts: Map<string, number[]>; sums: Map<string, number>; totals: Map<string, number> } {
    return {
      bounds: this.bounds,
      counts: new Map(this.counts),
      sums: new Map(this.sums),
      totals: new Map(this.totals),
    };
  }
}

/**
 * Render a joined label set as named Prometheus labels.
 *
 * @param labels - The label set, joined with a pipe.
 * @returns The named labels.
 */
function renderLabels(labels: string): string {
  const parts = labels.split("|");
  const names = ["service", "method", "route", "code"];

  return parts
    .map((value, index) =>
      value === undefined ? undefined : `${names[index] ?? "label"}="${escapeLabel(value)}"`,
    )
    .filter((part): part is string => part !== undefined)
    .join(",");
}

/**
 * Escape a label value.
 *
 * @param value - The value.
 * @returns The escaped value.
 */
function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/**
 * The registry the metrics live in.
 *
 * The registry is per process, which is what a service needs: the
 * exposition endpoint is served from the same process that handles the
 * requests.
 */
export class MetricsRegistry {
  private readonly requests = new Counter();
  private readonly authFailures = new Counter();
  private readonly rateLimited = new Counter();
  private readonly dbQueries = new Counter();
  private readonly duration = new Histogram([
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
  ]);
  private readonly dbDuration = new Histogram([0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5]);
  private inFlight = 0;

  constructor(private readonly serviceName: string) {}

  /** Record a finished request. */
  recordRequest(method: string, route: string, code: number, seconds: number): void {
    this.requests.add(`${this.serviceName}|${method}|${route}|${code}`);
    this.duration.observe(`${this.serviceName}|${method}|${route}`, seconds);
  }

  /** Record an authentication failure. */
  recordAuthFailure(reason: string): void {
    this.authFailures.add(`${this.serviceName}|${reason}`);
  }

  /** Record a rate limited request. */
  recordRateLimited(): void {
    this.rateLimited.add(this.serviceName);
  }

  /** Record a database query. */
  recordQuery(operation: string, seconds: number): void {
    this.dbQueries.add(`${this.serviceName}|${operation}`);
    this.dbDuration.observe(`${this.serviceName}|${operation}`, seconds);
  }

  /** Record that a request started. */
  startRequest(): void {
    this.inFlight += 1;
  }

  /** Record that a request finished. */
  finishRequest(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  /**
   * Render the metrics in the Prometheus exposition format.
   *
   * @returns The exposition text.
   */
  render(): string {
    const lines: string[] = [];

    lines.push(`# HELP ${METRIC_NAMES.requests} The number of HTTP requests.`);
    lines.push(`# TYPE ${METRIC_NAMES.requests} counter`);
    for (const [labels, value] of this.requests.snapshot()) {
      lines.push(`${METRIC_NAMES.requests}{${renderLabels(labels)}} ${value}`);
    }

    lines.push(`# HELP ${METRIC_NAMES.duration} The HTTP request duration.`);
    lines.push(`# TYPE ${METRIC_NAMES.duration} histogram`);
    this.renderHistogram(lines, METRIC_NAMES.duration, this.duration.snapshot());

    lines.push(`# HELP ${METRIC_NAMES.inFlight} The HTTP requests being handled.`);
    lines.push(`# TYPE ${METRIC_NAMES.inFlight} gauge`);
    lines.push(`${METRIC_NAMES.inFlight}{service="${this.serviceName}"} ${this.inFlight}`);

    lines.push(`# HELP ${METRIC_NAMES.authFailures} The authentication failures, by reason.`);
    lines.push(`# TYPE ${METRIC_NAMES.authFailures} counter`);
    for (const [labels, value] of this.authFailures.snapshot()) {
      lines.push(`${METRIC_NAMES.authFailures}{${renderLabels(labels)}} ${value}`);
    }

    lines.push(`# HELP ${METRIC_NAMES.rateLimited} The rate limited requests.`);
    lines.push(`# TYPE ${METRIC_NAMES.rateLimited} counter`);
    lines.push(`${METRIC_NAMES.rateLimited}{service="${this.serviceName}"} ${this.rateLimited.snapshot().get(this.serviceName) ?? 0}`);

    lines.push(`# HELP ${METRIC_NAMES.dbQueries} The database queries, by operation.`);
    lines.push(`# TYPE ${METRIC_NAMES.dbQueries} counter`);
    for (const [labels, value] of this.dbQueries.snapshot()) {
      lines.push(`${METRIC_NAMES.dbQueries}{${renderLabels(labels)}} ${value}`);
    }

    lines.push(`# HELP ${METRIC_NAMES.dbDuration} The database query duration.`);
    lines.push(`# TYPE ${METRIC_NAMES.dbDuration} histogram`);
    this.renderHistogram(lines, METRIC_NAMES.dbDuration, this.dbDuration.snapshot());

    lines.push(`# HELP process_start_time_seconds The start time of the process.`);
    lines.push(`# TYPE process_start_time_seconds gauge`);
    lines.push(`process_start_time_seconds{service="${this.serviceName}"} ${Math.floor(Date.now() / 1000)}`);

    return `${lines.join("\n")}\n`;
  }

  /**
   * Render one histogram.
   *
   * @param lines - The lines to append to.
   * @param name - The metric name.
   * @param histogram - The histogram's values.
   */
  private renderHistogram(
    lines: string[],
    name: string,
    histogram: ReturnType<Histogram["snapshot"]>,
  ): void {
    for (const [labels, counts] of histogram.counts) {
      const labelSet = renderLabels(labels);

      for (const [index, count] of counts.entries()) {
        const bound = histogram.bounds[index];
        const upper = bound === undefined ? "+Inf" : String(bound);
        lines.push(`${name}_bucket{${labelSet},le="${upper}"} ${count}`);
      }

      lines.push(`${name}_sum{${labelSet}} ${histogram.sums.get(labels) ?? 0}`);
      lines.push(`${name}_count{${labelSet}} ${histogram.totals.get(labels) ?? 0}`);
    }
  }
}
