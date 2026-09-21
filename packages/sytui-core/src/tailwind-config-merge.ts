import {
  MAX_PLUGINS,
  MAX_UTILITIES,
  dataRecord,
  entryKey,
  freeze,
  isDataRecord,
  limit,
  uniqueStrings,
  type TailwindConfigValue,
  type TailwindPluginDeclaration,
  type TailwindSafelistEntry,
  type TailwindSourcePaths,
  type TailwindUtilityDeclaration,
} from "./tailwind-config-private.ts";

export function mergeTheme(
  base: Readonly<Record<string, TailwindConfigValue>>,
  replace: Readonly<Record<string, TailwindConfigValue>>,
  extend: Readonly<Record<string, TailwindConfigValue>>,
): Readonly<Record<string, TailwindConfigValue>> {
  let result = { ...base } as Record<string, TailwindConfigValue>;
  for (const key of Object.keys(replace).toSorted()) result[key] = replace[key];
  result = deepMerge(result, extend);
  return dataRecord(result);
}

function deepMerge(
  base: Readonly<Record<string, TailwindConfigValue>>,
  extension: Readonly<Record<string, TailwindConfigValue>>,
): Record<string, TailwindConfigValue> {
  const result = { ...base } as Record<string, TailwindConfigValue>;
  for (const key of Object.keys(extension).toSorted()) {
    const value = extension[key];
    const previous = result[key];
    if (isDataRecord(previous) && isDataRecord(value))
      result[key] = dataRecord(deepMerge(previous, value));
    else result[key] = value;
  }
  return result;
}

export function mergeSources(
  base: TailwindSourcePaths,
  incoming: TailwindSourcePaths,
): TailwindSourcePaths {
  return freeze({
    paths: uniqueStrings([...base.paths, ...incoming.paths]),
    relative: incoming.relative || base.relative,
  });
}

export function mergeEntries(
  base: readonly TailwindSafelistEntry[],
  incoming: readonly TailwindSafelistEntry[],
): readonly TailwindSafelistEntry[] {
  const result = [...base];
  const keys = new Set(result.map(entryKey));
  for (const entry of incoming) {
    const key = entryKey(entry);
    if (!keys.has(key)) {
      keys.add(key);
      result.push(entry);
    }
  }
  return Object.freeze(result);
}

export function mergeStrings(
  base: readonly string[],
  incoming: readonly string[],
): readonly string[] {
  return uniqueStrings([...base, ...incoming]);
}

export function appendPlugins(
  base: readonly TailwindPluginDeclaration[],
  incoming: readonly TailwindPluginDeclaration[],
): readonly TailwindPluginDeclaration[] {
  if (base.length + incoming.length > MAX_PLUGINS)
    limit("plugin count", base.length + incoming.length);
  return Object.freeze([...base, ...incoming]);
}

export function mergeUtilities(
  base: readonly TailwindUtilityDeclaration[],
  incoming: readonly TailwindUtilityDeclaration[],
): readonly TailwindUtilityDeclaration[] {
  const result = [...base];
  const positions = new Map(result.map((utility, index) => [utility.name, index]));
  for (const utility of incoming) {
    const position = positions.get(utility.name);
    if (position === undefined) {
      positions.set(utility.name, result.length);
      result.push(utility);
    } else result[position] = utility;
  }
  if (result.length > MAX_UTILITIES) limit("utility count", result.length);
  return Object.freeze(result);
}
