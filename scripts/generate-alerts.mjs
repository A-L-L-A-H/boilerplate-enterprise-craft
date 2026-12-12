#!/usr/bin/env node
/**
 * Generate the Prometheus alerting rules from the declared objectives.
 *
 * The objectives live in `packages/db-contracts/schema/slos.json`. The
 * alerting rules are derived from them, so a service cannot forget to
 * declare its objectives and the rules cannot drift from them.
 *
 * The burn-rate rules follow the multi-window approach: a page is raised
 * when the error budget is being consumed quickly, and a ticket is raised
 * when it is being consumed slowly.
 *
 * Usage:
 *   node scripts/generate-alerts.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const sloPath = join(root, "packages", "db-contracts", "schema", "slos.json");
const outputPath = join(root, "infra", "observability", "prometheus", "rules", "slo.yml");

/**
 * Render a window as a Prometheus duration.
 *
 * @param {string} window - The window, e.g. `30d`.
 * @returns The Prometheus form.
 */
function promDuration(window) {
  const match = /^(\d+)([smhdwy])$/.exec(window);
  if (!match) throw new Error(`unsupported window: ${window}`);

  const [, amount, unit] = match;
  const units = { s: "s", m: "m", h: "h", d: "d", w: "w", y: "y" };

  return `${amount}${units[unit]}`;
}

/**
 * The error budget that is allowed to be consumed.
 *
 * @param {number} target - The availability target.
 * @returns The permitted error ratio.
 */
function errorBudget(target) {
  // The budget is rounded, so the generated expression reads cleanly.
  return Number((1 - target).toPrecision(6));
}

/**
 * Render the alerting rules for one service.
 *
 * @param {object} service - The declared objective.
 * @returns The rules, in the Prometheus format.
 */
function rulesFor(service) {
  const budget = errorBudget(service.availability.target);
  const window = promDuration(service.availability.window);

  // The long and short windows bracket the burn rate, so a page is
  // raised only when the budget is being consumed quickly.
  const longWindow = service.availability.window;
  const shortWindow = service.availability.window === "30d" ? "1h" : "5m";

  const pageBurn = 14.4;
  const ticketBurn = 6;

  return `# ${service.service}: the availability objective is ${(service.availability.target * 100).toFixed(3)}% over ${service.availability.window}.
- alert: ${service.service} AvailabilityBudgetBurn
  expr: |
    (
      sum by (service) (rate(http_requests_total{service="${service.service}",code=~"5.."}[${shortWindow}]))
      /
      sum by (service) (rate(http_requests_total{service="${service.service}"}[${shortWindow}]))
    ) > ${pageBurn} * ${budget}
    and
    (
      sum by (service) (rate(http_requests_total{service="${service.service}",code=~"5.."}[${longWindow}]))
      /
      sum by (service) (rate(http_requests_total{service="${service.service}"}[${longWindow}]))
    ) > ${pageBurn} * ${budget}
  for: 2m
  labels:
    severity: page
    service: ${service.service}
    module: ${service.module}
    slo: availability
  annotations:
    summary: "${service.service} is burning its error budget quickly."
    description: "The error rate of ${service.service} is consuming the availability budget more than ${pageBurn} times faster than allowed. The objective is ${(service.availability.target * 100).toFixed(3)}% over ${service.availability.window}."

- alert: ${service.service} AvailabilityBudgetBurnSlow
  expr: |
    (
      sum by (service) (rate(http_requests_total{service="${service.service}",code=~"5.."}[${shortWindow}]))
      /
      sum by (service) (rate(http_requests_total{service="${service.service}"}[${shortWindow}]))
    ) > ${ticketBurn} * ${budget}
    and
    (
      sum by (service) (rate(http_requests_total{service="${service.service}",code=~"5.."}[${longWindow}]))
      /
      sum by (service) (rate(http_requests_total{service="${service.service}"}[${longWindow}]))
    ) > ${ticketBurn} * ${budget}
  for: 15m
  labels:
    severity: ticket
    service: ${service.service}
    module: ${service.module}
    slo: availability
  annotations:
    summary: "${service.service} is burning its error budget."
    description: "The error rate of ${service.service} is consuming the availability budget more than ${ticketBurn} times faster than allowed."

- alert: ${service.service} LatencyObjectiveBreached
  expr: |
    (
      histogram_quantile(
        0.99,
        sum by (le, service) (rate(http_request_duration_seconds_bucket{service="${service.service}"}[5m]))
      )
    ) > ${(service.latency.threshold_ms / 1000).toFixed(3)}
  for: 10m
  labels:
    severity: ticket
    service: ${service.service}
    module: ${service.module}
    slo: latency
  annotations:
    summary: "${service.service} is slower than its objective."
    description: "The 99th percentile latency of ${service.service} is above ${service.latency.threshold_ms}ms, which is the threshold the objective allows."
`;
}

/**
 * Render the rules that do not come from a declared objective.
 *
 * @returns The rules, in the Prometheus format.
 */
function platformRules() {
  return `# The rules that watch the platform rather than one service.
- alert: ServiceDown
  expr: up{job=~"api-ts|api-go|worker-py|lib-rs|auth"} == 0
  for: 2m
  labels:
    severity: page
  annotations:
    summary: "{{ $labels.job }} is not serving traffic."
    description: "The service has been unreachable for more than two minutes."

- alert: ErrorBudgetExhausted
  expr: |
    (
      sum by (service) (rate(http_requests_total{code=~"5.."}[30d]))
      /
      sum by (service) (rate(http_requests_total[30d]))
    ) > 1
  for: 1h
  labels:
    severity: page
  annotations:
    summary: "{{ $labels.service }} has exhausted its error budget."
    description: "The availability objective for this service can no longer be met for the period."

- alert: AuthenticationFailuresSpiking
  expr: |
    sum by (service) (rate(http_requests_total{code="401"}[5m]))
    /
    sum by (service) (rate(http_requests_total[5m]))
    > 0.2
  for: 5m
  labels:
    severity: ticket
  annotations:
    summary: "{{ $labels.service }} is refusing many requests."
    description: "More than a fifth of the requests were refused with 401, which usually means a credential or a key rotation problem."

- alert: DatabaseUnreachable
  expr: pg_up == 0
  for: 1m
  labels:
    severity: page
  annotations:
    summary: "The database is unreachable."
    description: "The services cannot reach the database, so every request that needs data will fail."
`;
}

async function main() {
  const { services } = JSON.parse(await readFile(sloPath, "utf8"));

  const rules = [
    "# The alerting rules, generated from the declared objectives.",
    "# Run 'make observability-generate' after changing the objectives.",
    "groups:",
    "  - name: craft-slo",
    "    rules:",
  ];

  for (const service of services) {
    const body = rulesFor(service);
    // Every rule is indented under the group.
    for (const line of body.split("\n")) {
      if (line.trim().length === 0) continue;
      rules.push(`      ${line}`);
    }
  }

  const platform = platformRules();
  rules.push("  - name: craft-platform");
  rules.push("    rules:");
  for (const line of platform.split("\n")) {
    if (line.trim().length === 0) continue;
    rules.push(`      ${line}`);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${rules.join("\n")}\n`, "utf8");

  console.log(`  wrote ${outputPath.replace(`${root}/`, "")}`);
  console.log(`${services.length} service objectives turned into alerting rules.`);
}

await main();
