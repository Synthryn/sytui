import { logEvent } from "../../core/logging.ts";

const warned = new Set<string>();

/**
 * `name`, or `fallback` for a name `table` does not have, which only untyped code can pass: that is
 * logged once. `choice` says what is named, such as `size` or `variant`.
 */
export function knownName<K extends string, F extends K | undefined>(
  choice: string,
  name: K,
  table: Readonly<Record<K, unknown>>,
  fallback: F,
): K | F {
  if (Object.hasOwn(table, name)) return name;
  const expected = Object.keys(table).join(", ");
  const key = JSON.stringify([choice, name, expected]);
  if (!warned.has(key)) {
    warned.add(key);
    logEvent("warn", `sytui.control.unknown-${choice}`, {
      [choice]: name,
      expected,
      ...(fallback === undefined ? {} : { used: fallback }),
      ...(name === "default" && fallback !== undefined
        ? { hint: `the default ${choice} is called ${fallback}` }
        : {}),
    });
  }
  return fallback;
}
