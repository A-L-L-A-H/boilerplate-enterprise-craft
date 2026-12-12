import {
  resolveOrder,
  type ModuleManifest,
} from "@craft/module-manifest";

import type {
  ModuleContext,
  ModuleDefinition,
  ModuleEventHandler,
  ModuleHandler,
  ModuleJobHandler,
  ModuleLogger,
} from "./types.js";

/** A module that has been registered, with its resolved context. */
export interface RegisteredModule {
  /** The module's manifest. */
  manifest: ModuleManifest;
  /** The module definition. */
  definition: ModuleDefinition;
  /** The context handed to the module. */
  context: ModuleContext;
}

/** Options for building a registry. */
export interface RegistryOptions {
  /** Resolves configuration values for a module. */
  resolveConfig?: (manifest: ModuleManifest) => Record<string, unknown>;
  /** Builds a logger for a module. */
  createLogger?: (moduleId: string) => ModuleLogger;
}

/**
 * The module registry.
 *
 * Modules are registered in any order; the registry resolves the load
 * order from the `requires` field so a module is always initialised after
 * everything it depends on.
 */
export class ModuleRegistry {
  private readonly modules = new Map<string, RegisteredModule>();
  private readonly options: RegistryOptions;

  constructor(options: RegistryOptions = {}) {
    this.options = options;
  }

  /**
   * Register a module.
   *
   * @param definition - The module to register.
   * @throws When the module id is already registered.
   */
  register(definition: ModuleDefinition): void {
    const id = definition.manifest.id;
    if (this.modules.has(id)) {
      throw new Error(`module "${id}" is already registered`);
    }

    const context: ModuleContext = {
      manifest: definition.manifest,
      moduleId: id,
      config: this.options.resolveConfig?.(definition.manifest) ?? {},
      logger:
        this.options.createLogger?.(id) ??
        ({
          debug: () => {},
          info: () => {},
          warn: () => {},
          error: () => {},
        } satisfies ModuleLogger),
    };

    this.modules.set(id, { manifest: definition.manifest, definition, context });
  }

  /**
   * Resolve the load order and initialise every registered module.
   *
   * Modules are initialised in dependency order. If any module fails to
   * initialise, the ones already started are disposed, so the process
   * does not end up half-initialised.
   *
   * @returns The modules in load order.
   */
  async start(): Promise<RegisteredModule[]> {
    const ordered = this.resolveOrder();

    const started: RegisteredModule[] = [];
    try {
      for (const registered of ordered) {
        await registered.definition.register?.(registered.context);
        started.push(registered);
      }
    } catch (error) {
      // Unwind in reverse order so a partial start leaves nothing behind.
      for (const registered of started.reverse()) {
        try {
          await registered.definition.dispose?.(registered.context);
        } catch {
          // A failing dispose must not mask the original error.
        }
      }
      throw error;
    }

    return started;
  }

  /**
   * Resolve the load order without initialising anything.
   *
   * @returns The modules in dependency order.
   */
  resolveOrder(): RegisteredModule[] {
    const manifests = [...this.modules.values()].map((registered) => registered.manifest);
    const ordered = resolveOrder(manifests);
    return ordered.map((manifest) => this.modules.get(manifest.id)!);
  }

  /**
   * Dispose every module in reverse dependency order.
   */
  async stop(): Promise<void> {
    const ordered = this.resolveOrder().reverse();
    for (const registered of ordered) {
      await registered.definition.dispose?.(registered.context);
    }
  }

  /** Get a registered module by id. */
  get(id: string): RegisteredModule | undefined {
    return this.modules.get(id);
  }

  /** List the registered modules in load order. */
  list(): RegisteredModule[] {
    return this.resolveOrder();
  }

  /**
   * Find the handler for a request.
   *
   * The longest matching prefix wins, so a module can expose a specific
   * route alongside a catch-all.
   *
   * @param path - The request path, including the module prefix.
   * @returns The handler and the module that owns it, if any.
   */
  match(path: string): { handler: ModuleHandler; module: RegisteredModule } | undefined {
    let best: { handler: ModuleHandler; module: RegisteredModule; length: number } | undefined;

    for (const registered of this.modules.values()) {
      const prefix = `/${registered.manifest.id}`;
      if (!path.startsWith(prefix)) continue;

      for (const [routePath, handler] of Object.entries(registered.definition.routes ?? {})) {
        const fullPath = `${prefix}${routePath === "/" ? "" : routePath}`;
        const matches =
          fullPath === path || (path.startsWith(`${fullPath}/`) && fullPath !== "/");
        if (!matches) continue;

        if (!best || fullPath.length > best.length) {
          best = { handler, module: registered, length: fullPath.length };
        }
      }
    }

    return best ? { handler: best.handler, module: best.module } : undefined;
  }

  /** Collect every background job, keyed by job name. */
  jobs(): Map<string, { handler: ModuleJobHandler; module: RegisteredModule }> {
    const jobs = new Map<string, { handler: ModuleJobHandler; module: RegisteredModule }>();
    for (const registered of this.resolveOrder()) {
      for (const [name, handler] of Object.entries(registered.definition.jobs ?? {})) {
        jobs.set(name, { handler, module: registered });
      }
    }
    return jobs;
  }

  /** Collect every event handler, keyed by event name. */
  events(): Map<string, { handler: ModuleEventHandler; module: RegisteredModule }> {
    const handlers = new Map<string, { handler: ModuleEventHandler; module: RegisteredModule }>();
    for (const registered of this.resolveOrder()) {
      for (const [name, handler] of Object.entries(registered.definition.events ?? {})) {
        handlers.set(name, { handler, module: registered });
      }
    }
    return handlers;
  }

  /**
   * Collect every table declaration, keyed by table name.
   *
   * The runtime reconciles the database against this map. Tables owned by
   * different modules must not collide.
   */
  tables(): Map<string, { schema: unknown; module: RegisteredModule }> {
    const tables = new Map<string, { schema: unknown; module: RegisteredModule }>();
    for (const registered of this.resolveOrder()) {
      for (const [name, schema] of Object.entries(registered.definition.tables ?? {})) {
        if (tables.has(name)) {
          throw new Error(
            `table "${name}" is declared by both "${tables.get(name)!.module.manifest.id}" and "${registered.manifest.id}"`,
          );
        }
        tables.set(name, { schema, module: registered });
      }
    }
    return tables;
  }

  /**
   * Publish an event to every module that subscribes to it.
   *
   * @param name - The event name.
   * @param payload - The event payload.
   */
  async publish(name: string, payload: unknown): Promise<void> {
    for (const { handler, module } of this.events().values()) {
      if (!module.definition.events?.[name]) continue;
      await handler(payload, module.context);
    }
  }
}
