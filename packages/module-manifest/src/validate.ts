import {
  CAPABILITIES,
  CONFIG_TYPES,
  type Capability,
  type ConfigType,
  type ModuleManifest,
  type ModuleRoute,
} from "./types.js";

/** A single problem found in a manifest. */
export interface ManifestIssue {
  /** Dotted path to the offending field. */
  path: string;
  /** What went wrong. */
  message: string;
  /** Machine-readable rule identifier. */
  rule: string;
}

/** The outcome of validating a manifest. */
export interface ValidationResult {
  /** Whether the manifest is valid. */
  valid: boolean;
  /** Every problem found. Empty when the manifest is valid. */
  issues: ManifestIssue[];
}

const ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const TABLE_PATTERN = /^[a-z][a-z0-9_]*$/;
const EVENT_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;
const CONFIG_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const WINDOW_PATTERN = /^\d+[smhdwy]$/;
const PLATFORM_PATTERN = /^[\s^~><=v\d.|*]+$/;

/**
 * Validate a manifest and return every problem found.
 *
 * The rules here are intentionally duplicated in the Go, Python and Rust
 * runtimes so a manifest behaves identically everywhere. The JSON Schema
 * in `schema/module.schema.json` is the authoritative contract; this
 * function additionally enforces the cross-field rules a JSON Schema
 * cannot express.
 *
 * @param input - The parsed manifest, from YAML or JSON.
 * @returns The validation result.
 */
export function validateManifest(input: unknown): ValidationResult {
  const issues: ManifestIssue[] = [];

  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {
      valid: false,
      issues: [{ path: "", message: "manifest must be a mapping", rule: "manifest.type" }],
    };
  }

  const manifest = input as Record<string, unknown>;

  validateIdentity(manifest, issues);
  validateProvides(manifest, issues);
  validateRequires(manifest, issues);
  validateConfig(manifest, issues);
  validateSlo(manifest, issues);
  validateRoutes(manifest, issues);
  validateTables(manifest, issues);
  validateJobs(manifest, issues);
  validateEvents(manifest, issues);

  return { valid: issues.length === 0, issues };
}

function validateIdentity(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const id = manifest["id"];
  if (typeof id !== "string" || id.length === 0) {
    issues.push({ path: "id", message: "id is required", rule: "id.required" });
  } else if (!ID_PATTERN.test(id)) {
    issues.push({
      path: "id",
      message: `id "${id}" must be lower kebab-case`,
      rule: "id.format",
    });
  }

  const version = manifest["version"];
  // A YAML scalar such as `1.0` parses as a number; coerce it so the
  // format check, not the type, decides the outcome.
  const versionText = normalizeScalar(version);
  if (versionText.length === 0) {
    issues.push({ path: "version", message: "version is required", rule: "version.required" });
  } else if (!VERSION_PATTERN.test(versionText)) {
    issues.push({
      path: "version",
      message: `version "${versionText}" must be semantic (major.minor.patch)`,
      rule: "version.format",
    });
  }

  const platform = manifest["platform"];
  if (typeof platform !== "string" || platform.length === 0) {
    issues.push({ path: "platform", message: "platform is required", rule: "platform.required" });
  } else if (!PLATFORM_PATTERN.test(platform)) {
    issues.push({
      path: "platform",
      message: `platform "${platform}" is not a valid version range`,
      rule: "platform.format",
    });
  }
}

/**
 * Render a YAML scalar as the canonical string every runtime agrees on.
 *
 * A YAML scalar such as `1.0` parses as a float. Rendering it as `1`
 * would disagree with the runtimes that preserve the literal form, so
 * an integral float keeps one decimal place.
 */
function normalizeScalar(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
  }
  return String(value);
}

function validateProvides(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const provides = manifest["provides"];
  if (!Array.isArray(provides)) {
    issues.push({ path: "provides", message: "provides is required", rule: "provides.required" });
    return;
  }
  if (provides.length === 0) {
    issues.push({
      path: "provides",
      message: "provides must list at least one capability",
      rule: "provides.minItems",
    });
    return;
  }

  const seen = new Set<string>();
  for (const [index, capability] of provides.entries()) {
    if (typeof capability !== "string" || !CAPABILITIES.includes(capability as Capability)) {
      issues.push({
        path: `provides[${index}]`,
        message: `unknown capability "${String(capability)}"; expected one of ${CAPABILITIES.join(", ")}`,
        rule: "provides.enum",
      });
      continue;
    }
    if (seen.has(capability)) {
      issues.push({
        path: `provides[${index}]`,
        message: `duplicate capability "${capability}"`,
        rule: "provides.uniqueItems",
      });
    }
    seen.add(capability);
  }
}

function validateRequires(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const requires = manifest["requires"];
  if (requires === undefined) return;
  if (!Array.isArray(requires)) {
    issues.push({ path: "requires", message: "requires must be an array", rule: "requires.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, dependency] of requires.entries()) {
    if (typeof dependency !== "string" || !ID_PATTERN.test(dependency)) {
      issues.push({
        path: `requires[${index}]`,
        message: `dependency "${String(dependency)}" must be lower kebab-case`,
        rule: "requires.format",
      });
      continue;
    }
    if (seen.has(dependency)) {
      issues.push({
        path: `requires[${index}]`,
        message: `duplicate dependency "${dependency}"`,
        rule: "requires.uniqueItems",
      });
    }
    seen.add(dependency);
  }

  const id = manifest["id"];
  if (typeof id === "string" && seen.has(id)) {
    issues.push({
      path: "requires",
      message: `module "${id}" cannot require itself`,
      rule: "requires.selfReference",
    });
  }
}

function validateConfig(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const config = manifest["config"];
  if (config === undefined) return;
  if (!Array.isArray(config)) {
    issues.push({ path: "config", message: "config must be an array", rule: "config.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, entry] of config.entries()) {
    const path = `config[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      issues.push({ path, message: "config entry must be a mapping", rule: "config.entry" });
      continue;
    }

    const item = entry as Record<string, unknown>;
    const key = item["key"];
    if (typeof key !== "string" || !CONFIG_KEY_PATTERN.test(key)) {
      issues.push({
        path: `${path}.key`,
        message: `config key "${String(key)}" must be upper snake case`,
        rule: "config.key.format",
      });
    } else if (seen.has(key)) {
      issues.push({
        path: `${path}.key`,
        message: `duplicate config key "${key}"`,
        rule: "config.key.uniqueItems",
      });
    } else {
      seen.add(key);
    }

    const type = item["type"];
    if (typeof type !== "string" || !CONFIG_TYPES.includes(type as ConfigType)) {
      issues.push({
        path: `${path}.type`,
        message: `config type "${String(type)}" must be one of ${CONFIG_TYPES.join(", ")}`,
        rule: "config.type.enum",
      });
    }
  }
}

function validateSlo(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const slo = manifest["slo"];
  if (slo === undefined) return;
  if (typeof slo !== "object" || slo === null) {
    issues.push({ path: "slo", message: "slo must be a mapping", rule: "slo.type" });
    return;
  }

  const sloObject = slo as Record<string, unknown>;

  const availability = sloObject["availability"];
  if (typeof availability !== "object" || availability === null) {
    issues.push({
      path: "slo.availability",
      message: "slo.availability is required",
      rule: "slo.availability.required",
    });
  } else {
    const availabilityObject = availability as Record<string, unknown>;
    const target = availabilityObject["target"];
    if (typeof target !== "number" || target < 0.9 || target > 1) {
      issues.push({
        path: "slo.availability.target",
        message: "availability target must be a number between 0.9 and 1",
        rule: "slo.availability.range",
      });
    }
    const window = availabilityObject["window"];
    if (window !== undefined && (typeof window !== "string" || !WINDOW_PATTERN.test(window))) {
      issues.push({
        path: "slo.availability.window",
        message: `availability window "${String(window)}" must look like 30d`,
        rule: "slo.availability.window.format",
      });
    }
  }

  const latency = sloObject["latency"];
  if (typeof latency !== "object" || latency === null) {
    issues.push({
      path: "slo.latency",
      message: "slo.latency is required",
      rule: "slo.latency.required",
    });
  } else {
    const latencyObject = latency as Record<string, unknown>;
    const target = latencyObject["target"];
    if (typeof target !== "number" || target < 0.5 || target > 1) {
      issues.push({
        path: "slo.latency.target",
        message: "latency target must be a number between 0.5 and 1",
        rule: "slo.latency.range",
      });
    }
    const threshold = latencyObject["threshold_ms"];
    if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 1) {
      issues.push({
        path: "slo.latency.threshold_ms",
        message: "latency threshold_ms must be a positive integer",
        rule: "slo.latency.threshold",
      });
    }
  }
}

function validateRoutes(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const routes = manifest["routes"];
  if (routes === undefined) return;
  if (!Array.isArray(routes)) {
    issues.push({ path: "routes", message: "routes must be an array", rule: "routes.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, entry] of routes.entries()) {
    const path = `routes[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      issues.push({ path, message: "route entry must be a mapping", rule: "routes.entry" });
      continue;
    }

    const route = entry as Record<string, unknown>;
    const method = route["method"];
    const routePath = route["path"];

    if (typeof method !== "string") {
      issues.push({ path: `${path}.method`, message: "method is required", rule: "routes.method" });
    }
    if (typeof routePath !== "string" || !routePath.startsWith("/")) {
      issues.push({
        path: `${path}.path`,
        message: "path must start with a slash",
        rule: "routes.path",
      });
    }

    if (typeof method === "string" && typeof routePath === "string") {
      const signature = `${method.toUpperCase()} ${routePath}`;
      if (seen.has(signature)) {
        issues.push({
          path,
          message: `duplicate route "${signature}"`,
          rule: "routes.uniqueItems",
        });
      }
      seen.add(signature);
    }

    validateRouteScopes(route, path, issues);
  }
}

function validateRouteScopes(
  route: Record<string, unknown>,
  path: string,
  issues: ManifestIssue[],
): void {
  const scopes = route["scopes"];
  if (scopes === undefined) return;
  if (!Array.isArray(scopes)) {
    issues.push({ path: `${path}.scopes`, message: "scopes must be an array", rule: "routes.scopes.type" });
    return;
  }
  for (const [index, scope] of scopes.entries()) {
    if (typeof scope !== "string" || scope.length === 0) {
      issues.push({
        path: `${path}.scopes[${index}]`,
        message: "scope must be a non-empty string",
        rule: "routes.scopes.entry",
      });
    }
  }
}

function validateTables(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const tables = manifest["tables"];
  if (tables === undefined) return;
  if (!Array.isArray(tables)) {
    issues.push({ path: "tables", message: "tables must be an array", rule: "tables.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, entry] of tables.entries()) {
    const path = `tables[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      issues.push({ path, message: "table entry must be a mapping", rule: "tables.entry" });
      continue;
    }
    const name = (entry as Record<string, unknown>)["name"];
    if (typeof name !== "string" || !TABLE_PATTERN.test(name)) {
      issues.push({
        path: `${path}.name`,
        message: `table name "${String(name)}" must be lower snake case`,
        rule: "tables.name.format",
      });
    } else if (seen.has(name)) {
      issues.push({
        path: `${path}.name`,
        message: `duplicate table "${name}"`,
        rule: "tables.name.uniqueItems",
      });
    } else {
      seen.add(name);
    }
  }
}

function validateJobs(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const jobs = manifest["jobs"];
  if (jobs === undefined) return;
  if (!Array.isArray(jobs)) {
    issues.push({ path: "jobs", message: "jobs must be an array", rule: "jobs.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, entry] of jobs.entries()) {
    const path = `jobs[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      issues.push({ path, message: "job entry must be a mapping", rule: "jobs.entry" });
      continue;
    }
    const job = entry as Record<string, unknown>;
    const name = job["name"];
    if (typeof name !== "string" || !ID_PATTERN.test(name)) {
      issues.push({
        path: `${path}.name`,
        message: `job name "${String(name)}" must be lower kebab-case`,
        rule: "jobs.name.format",
      });
    } else if (seen.has(name)) {
      issues.push({
        path: `${path}.name`,
        message: `duplicate job "${name}"`,
        rule: "jobs.name.uniqueItems",
      });
    } else {
      seen.add(name);
    }
    if (typeof job["schedule"] !== "string" || job["schedule"].length === 0) {
      issues.push({
        path: `${path}.schedule`,
        message: "schedule is required",
        rule: "jobs.schedule.required",
      });
    }
  }
}

function validateEvents(manifest: Record<string, unknown>, issues: ManifestIssue[]): void {
  const events = manifest["events"];
  if (events === undefined) return;
  if (!Array.isArray(events)) {
    issues.push({ path: "events", message: "events must be an array", rule: "events.type" });
    return;
  }

  const seen = new Set<string>();
  for (const [index, entry] of events.entries()) {
    const path = `events[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      issues.push({ path, message: "event entry must be a mapping", rule: "events.entry" });
      continue;
    }
    const event = entry as Record<string, unknown>;
    const name = event["name"];
    if (typeof name !== "string" || !EVENT_PATTERN.test(name)) {
      issues.push({
        path: `${path}.name`,
        message: `event name "${String(name)}" must be dotted lower case, e.g. users.created`,
        rule: "events.name.format",
      });
    } else if (seen.has(name)) {
      issues.push({
        path: `${path}.name`,
        message: `duplicate event "${name}"`,
        rule: "events.name.uniqueItems",
      });
    } else {
      seen.add(name);
    }
  }
}

/**
 * Normalise a validated manifest into the shape the runtime consumes.
 *
 * Applies the defaults the schema declares, so downstream code never has
 * to deal with an absent optional field.
 *
 * @param input - The raw parsed manifest.
 * @returns The normalised manifest.
 */
export function normalizeManifest(input: unknown): ModuleManifest {
  const manifest = input as Record<string, unknown>;

  return {
    id: manifest["id"] as string,
    version: manifest["version"] as string,
    platform: manifest["platform"] as string,
    description: manifest["description"] as string | undefined,
    maintainers: (manifest["maintainers"] as ModuleManifest["maintainers"]) ?? [],
    provides: (manifest["provides"] as ModuleManifest["provides"]) ?? [],
    requires: (manifest["requires"] as ModuleManifest["requires"]) ?? [],
    config: ((manifest["config"] as ModuleManifest["config"]) ?? []).map((entry) => ({
      key: entry.key,
      type: entry.type,
      default: entry.default,
      required: entry.required ?? false,
      description: entry.description,
      secret: entry.secret ?? false,
    })),
    slo: manifest["slo"] as ModuleManifest["slo"],
    routes: ((manifest["routes"] as ModuleManifest["routes"]) ?? []).map(
      (route: ModuleRoute) => ({
        method: route.method,
        path: route.path,
        operation_id: route.operation_id,
        auth: route.auth ?? true,
        scopes: route.scopes ?? [],
      }),
    ),
    tables: (manifest["tables"] as ModuleManifest["tables"]) ?? [],
    jobs: (manifest["jobs"] as ModuleManifest["jobs"]) ?? [],
    events: ((manifest["events"] as ModuleManifest["events"]) ?? []).map((event) => ({
      name: event.name,
      publishes: event.publishes ?? false,
      subscribes: event.subscribes ?? false,
      description: event.description,
    })),
  };
}
