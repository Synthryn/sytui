const MAX_OWNERS = 12;

function nameOf(type: unknown): string | null {
  if (typeof type === "function") {
    const named = type as { displayName?: unknown; name?: unknown };
    for (const name of [named.displayName, named.name]) {
      if (typeof name === "string" && name !== "") return name;
    }
    return null;
  }
  if (typeof type === "object" && type !== null) {
    const wrapped = type as { displayName?: unknown; render?: unknown; type?: unknown };
    if (typeof wrapped.displayName === "string" && wrapped.displayName !== "") {
      return wrapped.displayName;
    }
    return nameOf(wrapped.render ?? wrapped.type);
  }
  return null;
}

/** The fiber's development-only owner link. */
function ownerOf(fiber: unknown): unknown {
  return typeof fiber === "object" && fiber !== null
    ? Reflect.get(fiber, "_debugOwner")
    : undefined;
}

/**
 * The component names that own a host element, outermost first (`App > Card`), read from the
 * development-only `_debugOwner` chain of its fiber. Production builds carry no chain: "".
 */
export function ownerStackOf(fiber: unknown): string {
  const names: string[] = [];
  let current: unknown = ownerOf(fiber);
  for (let depth = 0; depth < MAX_OWNERS && current !== null && current !== undefined; depth += 1) {
    const name = nameOf(Reflect.get(Object(current), "type"));
    if (name !== null) names.push(name);
    current = ownerOf(current);
  }
  return names.toReversed().join(" > ");
}
