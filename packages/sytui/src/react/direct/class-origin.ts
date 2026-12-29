import type { ClassContext, DirectInstance } from "./contract.ts";

/** Who the class diagnostics of `instance` are attributed to. */
export function contextOf(instance: DirectInstance): ClassContext {
  return {
    component: instance.type,
    element: instance.kind,
    owner: instance.owner,
  };
}

/**
 * The class string that names `token` on `instance`: its own, or that of the ancestor whose
 * variant (`*:`, `[&_…]:`) styles it. Undefined for a token no mounted class string holds.
 */
export function classStringNaming(instance: DirectInstance, token: string): string | undefined {
  for (let at: DirectInstance | null = instance; at !== null; at = at.parent) {
    if (at.classes.split(/\s+/u).includes(token)) return at.classes;
  }
  return undefined;
}
