import type { Report } from "./report.ts";

const isList = (value: unknown): value is readonly string[] => Array.isArray(value);

/** What two reports tell differently, one line for each element or row. */
export function differences(
  shown: Report,
  expected: Report,
  parts: readonly (keyof Report)[],
): readonly string[] {
  return parts.flatMap((part) => {
    const [one, other] = [shown[part], expected[part]];
    const entries = (value: typeof one): ReadonlyMap<string, string> =>
      new Map(isList(value) ? value.map((row, at) => [String(at), row]) : Object.entries(value));
    const [held, wanted] = [entries(one), entries(other)];
    return [...new Set([...held.keys(), ...wanted.keys()])]
      .filter((name) => held.get(name) !== wanted.get(name))
      .map(
        (name) => `${part} ${name}:\n  ${String(held.get(name))}\n  ${String(wanted.get(name))}`,
      );
  });
}
