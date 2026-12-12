import type { ModuleManifest } from "@craft/module-manifest";

/**
 * A request handled by a module.
 *
 * The shape is deliberately framework-neutral: the HTTP runtime adapts
 * whatever framework it uses into this structure, so a module written
 * against the SDK runs unchanged on any Craft service.
 */
export interface ModuleRequest {
  /** HTTP method, upper case. */
  method: string;
  /** Path with the module prefix already stripped. */
  path: string;
  /** Parsed query parameters. */
  query: Record<string, string | string[]>;
  /** Parsed request body. */
  body: unknown;
  /** Request headers, lower-cased keys. */
  headers: Record<string, string>;
  /** The authenticated principal, when the route requires one. */
  principal?: ModulePrincipal;
}

/** The authenticated caller. */
export interface ModulePrincipal {
  /** Subject identifier from the token. */
  subject: string;
  /** Roles held by the principal. */
  roles: string[];
  /** Scopes granted to the principal. */
  scopes: string[];
  /** Tenant the principal operates in. */
  tenant?: string;
}

/** A response produced by a module. */
export interface ModuleResponse {
  /** HTTP status code. */
  status: number;
  /** Response headers. */
  headers: Record<string, string>;
  /** Response body. */
  body?: unknown;
}

/** A module route handler. */
export type ModuleHandler = (
  request: ModuleRequest,
) => ModuleResponse | Promise<ModuleResponse>;

/** The context a module receives when it is registered. */
export interface ModuleContext {
  /** The module's own manifest. */
  manifest: ModuleManifest;
  /** The id of the module that registered this one. */
  moduleId: string;
  /** Configuration values resolved from the environment. */
  config: Record<string, unknown>;
  /** A logger scoped to the module. */
  logger: ModuleLogger;
}

/** A logger handed to a module. */
export interface ModuleLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

/**
 * A module definition.
 *
 * A module is the unit of composition: it declares what it provides and
 * what it needs, and the platform wires it in.
 */
export interface ModuleDefinition {
  /** The module's manifest, as a plain object. */
  manifest: ModuleManifest;
  /**
   * HTTP routes, keyed by path relative to the module prefix.
   *
   * The runtime mounts them under the module's prefix, so a module never
   * needs to know where it is mounted.
   */
  routes?: Record<string, ModuleHandler>;
  /**
   * Tables the module owns, keyed by table name.
   *
   * The declaration drives schema reconciliation. The runtime never
   * migrates on its own.
   */
  tables?: Record<string, unknown>;
  /** Background jobs the module schedules. */
  jobs?: Record<string, ModuleJobHandler>;
  /** Event handlers, keyed by event name. */
  events?: Record<string, ModuleEventHandler>;
  /** Called once when the module is registered. */
  register?(context: ModuleContext): void | Promise<void>;
  /** Called once when the module is unregistered. */
  dispose?(context: ModuleContext): void | Promise<void>;
}

/** A background job handler. */
export type ModuleJobHandler = (context: ModuleContext) => Promise<void> | void;

/** An event handler. */
export type ModuleEventHandler = (
  payload: unknown,
  context: ModuleContext,
) => Promise<void> | void;
