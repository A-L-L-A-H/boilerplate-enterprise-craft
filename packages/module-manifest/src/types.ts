/**
 * The manifest contract.
 *
 * These types mirror `schema/module.schema.json` field for field. The
 * JSON Schema is the authoritative artifact: it is what CI validates
 * against, and it is what the other three runtimes read. The types here
 * exist so TypeScript callers get the same guarantees at compile time.
 */

/** Capabilities a module can contribute to the platform. */
export const CAPABILITIES = [
  "http.routes",
  "db.tables",
  "jobs",
  "events",
  "policies",
  "cli.commands",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Configuration value types a module may declare. */
export const CONFIG_TYPES = [
  "string",
  "integer",
  "number",
  "boolean",
  "array",
  "object",
] as const;

export type ConfigType = (typeof CONFIG_TYPES)[number];

/** A configuration key a module reads. */
export interface ModuleConfigKey {
  /** Environment-style key, upper snake case. */
  key: string;
  /** Expected value type. */
  type: ConfigType;
  /** Value used when the key is absent from the environment. */
  default?: unknown;
  /** Whether the module refuses to start without this key. */
  required: boolean;
  /** Human-readable description. */
  description?: string;
  /** When true the value is read from the secret store and never logged. */
  secret: boolean;
}

/** Availability objective. */
export interface SloAvailability {
  /** Fraction of requests that must succeed. */
  target: number;
  /** Rolling evaluation window, e.g. `30d`. */
  window: string;
}

/** Latency objective. */
export interface SloLatency {
  /** Fraction of requests that must complete within the threshold. */
  target: number;
  /** Threshold in milliseconds. */
  threshold_ms: number;
}

/** The objectives a module is held to. */
export interface ModuleSlo {
  availability: SloAvailability;
  latency: SloLatency;
}

/** An HTTP route a module contributes. */
export interface ModuleRoute {
  /** Lower-case HTTP method. */
  method: "get" | "post" | "put" | "patch" | "delete";
  /** Absolute path, beginning with a slash. */
  path: string;
  /** Stable operation identifier, matched against the OpenAPI contract. */
  operation_id?: string;
  /** Whether the route requires an authenticated principal. */
  auth: boolean;
  /** Scopes the caller must hold. */
  scopes: string[];
}

/** A table a module owns. */
export interface ModuleTable {
  /** Table name, lower snake case. */
  name: string;
  /** Human-readable description. */
  description?: string;
}

/** A background job a module schedules. */
export interface ModuleJob {
  /** Job name, lower kebab-case. */
  name: string;
  /** Cron expression. */
  schedule: string;
  /** Human-readable description. */
  description?: string;
}

/** An event type a module publishes or subscribes to. */
export interface ModuleEvent {
  /** Dotted event name, e.g. `users.created`. */
  name: string;
  /** Whether the module publishes this event. */
  publishes: boolean;
  /** Whether the module subscribes to this event. */
  subscribes: boolean;
  /** Human-readable description. */
  description?: string;
}

/** A module maintainer. */
export interface ModuleMaintainer {
  name: string;
  email?: string;
}

/**
 * A parsed and validated module manifest.
 *
 * Every field is required or has a concrete default, so consumers never
 * need to handle an undefined branch.
 */
export interface ModuleManifest {
  /** Stable, unique identifier. */
  id: string;
  /** Semantic version of the module. */
  version: string;
  /** Compatible platform version range. */
  platform: string;
  /** Human-readable description. */
  description?: string;
  /** Module maintainers. */
  maintainers: ModuleMaintainer[];
  /** Capabilities this module contributes. */
  provides: Capability[];
  /** Ids of modules that must be registered first. */
  requires: string[];
  /** Configuration keys the module reads. */
  config: ModuleConfigKey[];
  /** Objectives this module is held to. */
  slo?: ModuleSlo;
  /** HTTP routes the module contributes. */
  routes: ModuleRoute[];
  /** Tables the module owns. */
  tables: ModuleTable[];
  /** Background jobs the module schedules. */
  jobs: ModuleJob[];
  /** Event types the module publishes or subscribes to. */
  events: ModuleEvent[];
}
