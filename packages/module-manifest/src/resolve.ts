import type { ModuleManifest } from "./types.js";

/** Thrown when the module dependency graph cannot be resolved. */
export class DependencyError extends Error {
  constructor(
    message: string,
    readonly cycle?: string[],
    readonly missing?: string[],
  ) {
    super(message);
    this.name = "DependencyError";
  }
}

/**
 * Resolve module dependencies into a load order.
 *
 * The returned order guarantees that every module appears after all the
 * modules it requires. Modules that do not depend on each other keep their
 * original relative order, so the result is deterministic.
 *
 * @param manifests - The modules to order.
 * @returns The manifests in dependency order.
 * @throws DependencyError when a dependency is missing or the graph has a cycle.
 */
export function resolveOrder(manifests: ModuleManifest[]): ModuleManifest[] {
  const byId = new Map<string, ModuleManifest>();
  for (const manifest of manifests) {
    if (byId.has(manifest.id)) {
      throw new DependencyError(`duplicate module id "${manifest.id}"`);
    }
    byId.set(manifest.id, manifest);
  }

  const missing: string[] = [];
  for (const manifest of manifests) {
    for (const dependency of manifest.requires) {
      if (!byId.has(dependency)) {
        missing.push(`${manifest.id} requires "${dependency}" which is not registered`);
      }
    }
  }
  if (missing.length > 0) {
    throw new DependencyError(`unresolved module dependencies:\n  ${missing.join("\n  ")}`, undefined, missing);
  }

  const ordered: ModuleManifest[] = [];
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (manifest: ModuleManifest): void => {
    const current = state.get(manifest.id);
    if (current === "done") return;
    if (current === "visiting") {
      const cycleStart = stack.indexOf(manifest.id);
      const cycle = [...stack.slice(cycleStart), manifest.id];
      throw new DependencyError(
        `module dependency cycle detected: ${cycle.join(" -> ")}`,
        cycle,
      );
    }

    state.set(manifest.id, "visiting");
    stack.push(manifest.id);

    for (const dependency of manifest.requires) {
      const dependencyManifest = byId.get(dependency);
      if (dependencyManifest) {
        visit(dependencyManifest);
      }
    }

    stack.pop();
    state.set(manifest.id, "done");
    ordered.push(manifest);
  };

  for (const manifest of manifests) {
    visit(manifest);
  }

  return ordered;
}

/**
 * Build an index of which modules depend on a given module.
 *
 * Useful for shutting a module down in reverse order, and for reporting
 * what a module would affect.
 *
 * @param manifests - The registered modules.
 * @returns A map of module id to the ids of its direct dependents.
 */
export function buildDependentsIndex(manifests: ModuleManifest[]): Map<string, string[]> {
  const dependents = new Map<string, string[]>();
  for (const manifest of manifests) {
    for (const dependency of manifest.requires) {
      const existing = dependents.get(dependency) ?? [];
      existing.push(manifest.id);
      dependents.set(dependency, existing);
    }
  }
  return dependents;
}
