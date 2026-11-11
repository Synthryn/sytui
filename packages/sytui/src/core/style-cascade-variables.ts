import type { CssValue } from "../spec/index.ts";

import { MAX_STYLE_CASCADE_DECLARATIONS } from "./style-cascade.ts";

const CSS_VALUE_KINDS = new Set(
  "keyword string number percentage length angle dimension color url var calc min max clamp function list group operator raw".split(
    " ",
  ),
);
const MAX_CUSTOM_PROPERTY_NODES = MAX_STYLE_CASCADE_DECLARATIONS;
const MAX_CUSTOM_PROPERTY_DEPENDENCIES = 8_192;

export type CustomPropertyValue = CssValue | string;

export function evaluateCustomProperties(
  values: ReadonlyMap<string, CustomPropertyValue>,
): ReadonlyMap<string, string> {
  if (values.size > MAX_CUSTOM_PROPERTY_NODES) {
    throw new RangeError("CSS custom property count exceeds its limit");
  }
  const dependencies = new Map<string, readonly string[]>();
  let dependencyCount = 0;
  for (const [property, value] of values) {
    if (typeof value === "string") {
      dependencies.set(property, []);
      continue;
    }
    const references = new Set<string>();
    collectVariableReferences(value, references);
    dependencyCount += references.size;
    if (dependencyCount > MAX_CUSTOM_PROPERTY_DEPENDENCIES) {
      throw new RangeError("CSS custom property dependency count exceeds its limit");
    }
    dependencies.set(property, [...references]);
  }

  const cycleNodes = new Set<string>();
  const state = new Map<string, "visiting" | "visited">();
  const path: string[] = [];
  const visit = (property: string): void => {
    const current = state.get(property);
    if (current === "visited") return;
    if (current === "visiting") {
      const cycleStart = path.indexOf(property);
      if (cycleStart >= 0) {
        for (const node of path.slice(cycleStart)) cycleNodes.add(node);
      }
      return;
    }
    state.set(property, "visiting");
    path.push(property);
    for (const dependency of dependencies.get(property) ?? []) {
      if (values.has(dependency)) visit(dependency);
    }
    path.pop();
    state.set(property, "visited");
  };
  for (const property of values.keys()) visit(property);

  const computed = new Map<string, string>();
  for (const property of values.keys()) {
    if (cycleNodes.has(property)) continue;
    const value = values.get(property);
    if (value === undefined) continue;
    if (typeof value === "string") {
      computed.set(property, value);
      continue;
    }
    const resolved = substituteCssVariables(value, values, new Set<string>(), cycleNodes, computed);
    if (resolved !== undefined) computed.set(property, resolved);
  }
  return computed;
}

function collectVariableReferences(value: CssValue, references: Set<string>): void {
  if (value.kind === "var") {
    references.add(value.name);
    if (value.fallback !== null) collectVariableReferences(value.fallback, references);
    return;
  }
  for (const child of cssValueChildren(value)) collectVariableReferences(child, references);
}

export function isReadonlyMap<Value>(
  value: ReadonlyMap<string, Value> | Readonly<Record<string, Value>>,
): value is ReadonlyMap<string, Value> {
  return typeof value.get === "function" && typeof value.entries === "function";
}

export function immutableMap(
  entries: readonly (readonly [string, unknown])[],
): ReadonlyMap<string, unknown> {
  const backing = new Map(entries);
  const result: ReadonlyMap<string, unknown> = {
    get: (key) => backing.get(key),
    has: (key) => backing.has(key),
    forEach: (callback, thisArg) => backing.forEach(callback, thisArg),
    keys: () => backing.keys(),
    values: () => backing.values(),
    entries: () => backing.entries(),
    [Symbol.iterator]: () => backing[Symbol.iterator](),
    get size() {
      return backing.size;
    },
  };
  return Object.freeze(result);
}

export function substituteCssVariables(
  value: CssValue,
  variables: ReadonlyMap<string, CustomPropertyValue>,
  stack: Set<string> = new Set<string>(),
  invalidVariables: ReadonlySet<string> = new Set<string>(),
  computed?: Map<string, string>,
): string | undefined {
  if (value.kind === "var")
    return resolveVariable(value, variables, stack, invalidVariables, computed);
  const replacements: Array<{
    readonly start: number;
    readonly end: number;
    readonly value: string;
  }> = [];
  if (
    !collectVariableReplacements(value, variables, stack, invalidVariables, computed, replacements)
  ) {
    return undefined;
  }
  if (replacements.length === 0) return value.raw;
  let source = value.raw;
  for (const replacement of replacements.toSorted((left, right) => right.start - left.start)) {
    const start = byteToUnit(source, replacement.start - value.start);
    const end = byteToUnit(source, replacement.end - value.start);
    source = `${source.slice(0, start)}${replacement.value}${source.slice(end)}`;
  }
  return source;
}

function collectVariableReplacements(
  value: CssValue,
  variables: ReadonlyMap<string, CustomPropertyValue>,
  stack: Set<string>,
  invalidVariables: ReadonlySet<string>,
  computed: Map<string, string> | undefined,
  replacements: Array<{ readonly start: number; readonly end: number; readonly value: string }>,
): boolean {
  if (value.kind === "var") {
    const replacement = resolveVariable(value, variables, stack, invalidVariables, computed);
    if (replacement === undefined) return false;
    replacements.push({
      start: value.start,
      end: value.end,
      value: replacement,
    });
    return true;
  }
  return cssValueChildren(value).every((child) =>
    collectVariableReplacements(child, variables, stack, invalidVariables, computed, replacements),
  );
}

function resolveVariable(
  value: Extract<CssValue, { readonly kind: "var" }>,
  variables: ReadonlyMap<string, CustomPropertyValue>,
  stack: Set<string>,
  invalidVariables: ReadonlySet<string>,
  computed: Map<string, string> | undefined,
): string | undefined {
  if (invalidVariables.has(value.name)) {
    return value.fallback === null
      ? undefined
      : substituteCssVariables(value.fallback, variables, stack, invalidVariables, computed);
  }
  const replacement = variables.get(value.name);
  if (replacement === undefined || !variables.has(value.name)) {
    if (value.fallback === null) return undefined;
    return substituteCssVariables(value.fallback, variables, stack, invalidVariables, computed);
  }
  if (computed?.has(value.name)) return computed.get(value.name);
  if (stack.has(value.name)) return undefined;
  if (typeof replacement === "string") return replacement;
  stack.add(value.name);
  try {
    const resolved = substituteCssVariables(
      replacement,
      variables,
      stack,
      invalidVariables,
      computed,
    );
    if (resolved !== undefined) {
      computed?.set(value.name, resolved);
      return resolved;
    }
    return value.fallback === null
      ? undefined
      : substituteCssVariables(value.fallback, variables, stack, invalidVariables, computed);
  } finally {
    stack.delete(value.name);
  }
}

function cssValueChildren(value: CssValue): readonly CssValue[] {
  if ("values" in value) return value.values;
  if ("arguments" in value) return value.arguments;
  if (value.kind === "group") return [value.value];
  return value.kind === "color" && value.color.kind === "function" ? value.color.arguments : [];
}

function byteToUnit(source: string, bytes: number): number {
  if (bytes <= 0) return 0;
  let offset = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (offset >= bytes) return index;
    const point = source.codePointAt(index) ?? 0;
    offset += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (point > 0xffff) index += 1;
  }
  return source.length;
}

export function isCssValue(value: unknown): value is CssValue {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  const raw = ownValue(value, "raw");
  return typeof raw === "string" && typeof kind === "string" && CSS_VALUE_KINDS.has(kind);
}

export function containsCssVariable(value: CssValue): boolean {
  if (value.kind === "var") return true;
  return cssValueChildren(value).some(containsCssVariable);
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
