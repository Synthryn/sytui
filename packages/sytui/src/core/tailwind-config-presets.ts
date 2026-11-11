import {
  MAX_SAFELIST_ENTRIES,
  MAX_PLUGINS,
  MAX_SELECTOR_LENGTH,
  MAX_TAILWIND_PRESET_DEPTH,
  MAX_TAILWIND_PRESET_EDGES,
  MAX_TAILWIND_PRESET_LAYERS,
  MAX_TAILWIND_PRESET_NODES,
  MAX_UTILITY_NAME_LENGTH,
  MAX_UTILITIES,
  PLUGIN_KEYS,
  array,
  freeze,
  freezeRecord,
  invalid,
  isRecord,
  limit,
  ownKeys,
  property,
  record,
  string,
  text,
  type TailwindConfigParseOptions,
  type TailwindPluginDeclaration,
  type TailwindUtilityDeclaration,
  type TailwindVariantDeclaration,
} from "./tailwind-config-private.ts";
import { cloneTailwindConfigData } from "./tailwind-config-clone.ts";

interface PresetBudget {
  edges: number;
  layers: number;
  nodes: number;
}

export function collectTailwindConfigLayers(
  value: unknown,
  layers: Readonly<Record<string, unknown>>[],
  ancestors: Set<object>,
  expanded: Set<object>,
  depth: number,
  budget: PresetBudget,
): void {
  if (depth > MAX_TAILWIND_PRESET_DEPTH) limit("preset nesting depth", depth);
  const config = record(value, "Tailwind configuration");
  if (ancestors.has(config)) invalid("an acyclic Tailwind preset graph", "cycle");
  if (expanded.has(config)) return;
  budget.nodes += 1;
  if (budget.nodes > MAX_TAILWIND_PRESET_NODES) limit("preset node count", budget.nodes);
  expanded.add(config);
  const nextAncestors = new Set(ancestors).add(config);
  const presets = property(config, "presets");
  if (presets !== undefined) {
    const values = array(presets, "Tailwind presets");
    for (const preset of values) {
      budget.edges += 1;
      if (budget.edges > MAX_TAILWIND_PRESET_EDGES) limit("preset edge count", budget.edges);
      collectTailwindConfigLayers(preset, layers, nextAncestors, expanded, depth + 1, budget);
    }
  }
  budget.layers += 1;
  if (budget.layers > MAX_TAILWIND_PRESET_LAYERS)
    limit("accumulated preset layer count", budget.layers);
  layers.push(config);
}

export function parseTailwindPlugins(
  value: unknown,
  options: TailwindConfigParseOptions,
): readonly TailwindPluginDeclaration[] {
  const values = array(value, "plugins");
  if (values.length > MAX_PLUGINS) limit("plugin count", values.length);
  return Object.freeze(
    values.map((entry, index) => parseTailwindPlugin(entry, `plugins[${index}]`, options)),
  );
}

function parseTailwindPlugin(
  value: unknown,
  label: string,
  options: TailwindConfigParseOptions,
): TailwindPluginDeclaration {
  if (typeof value === "string") {
    validatePluginId(value, label);
    return freeze({ id: value, kind: "package", options: null, utilities: [], variants: [] });
  }
  const plugin = record(value, label);
  for (const key of ownKeys(plugin))
    if (!PLUGIN_KEYS.has(key)) invalid("supported plugin keys", key);
  const handler = property(plugin, "handler");
  let kind: TailwindPluginDeclaration["kind"] = "package";
  let idValue = property(plugin, "name") ?? property(plugin, "id");
  if (handler !== undefined) {
    if (isRecord(handler) && property(handler, "registered") !== undefined) {
      for (const key of ownKeys(handler)) {
        if (key !== "registered") invalid("registered plugin handler keys", key);
      }
      const registeredId = string(property(handler, "registered"), `${label}.handler.registered`);
      if (!options.registeredPluginIds?.has(registeredId)) {
        invalid("a host-registered plugin identifier", registeredId);
      }
      idValue = registeredId;
      kind = "registered";
    } else {
      idValue = string(handler, `${label}.handler`);
    }
  }
  const id = string(idValue, `${label}.id`);
  validatePluginId(id, label);
  const optionsValue = property(plugin, "options");
  const utilitiesValue = property(plugin, "utilities");
  const variantsValue = property(plugin, "variants");
  return freeze({
    id,
    kind,
    options:
      optionsValue === undefined
        ? null
        : cloneTailwindConfigData(optionsValue, `${label}.options`, 0),
    utilities:
      utilitiesValue === undefined
        ? Object.freeze([])
        : parseTailwindUtilities(utilitiesValue, `${label}.utilities`),
    variants:
      variantsValue === undefined
        ? Object.freeze([])
        : parseTailwindVariants(variantsValue, `${label}.variants`),
  });
}

export function parseTailwindUtilities(
  value: unknown,
  label: string,
): readonly TailwindUtilityDeclaration[] {
  const entries: unknown[] = [];
  if (Array.isArray(value)) {
    for (const entry of array(value, label)) entries.push(entry);
  } else {
    const source = record(value, label);
    for (const name of [...ownKeys(source)].toSorted())
      entries.push({ name, declarations: property(source, name) });
  }
  if (entries.length > MAX_UTILITIES) limit(`${label} count`, entries.length);
  return Object.freeze(
    entries.map((entry, index) => parseTailwindUtility(entry, `${label}[${index}]`)),
  );
}

function parseTailwindUtility(value: unknown, label: string): TailwindUtilityDeclaration {
  const source = record(value, label);
  for (const key of ownKeys(source)) {
    if (key !== "name" && key !== "declarations" && key !== "variants")
      invalid("utility declaration keys", key);
  }
  const name = parseUtilityName(property(source, "name"), `${label}.name`);
  const declarationsValue = property(source, "declarations");
  const declarations = record(declarationsValue, `${label}.declarations`);
  const normalized: Record<string, string | number> = {};
  const keys = [...ownKeys(declarations)].toSorted();
  if (keys.length === 0) invalid("a non-empty CSS declaration map", label);
  for (const key of keys) {
    if (!/^(?:--[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)$/u.test(key))
      invalid("a CSS property name", key);
    const declaration = property(declarations, key);
    if (
      (typeof declaration !== "string" && typeof declaration !== "number") ||
      (typeof declaration === "number" && !Number.isFinite(declaration))
    ) {
      invalid("a finite string or number CSS declaration value", `${label}.${key}`);
    }
    if (typeof declaration === "string") text(declaration, `${label}.${key}`);
    normalized[key] = declaration;
  }
  const variantsValue = property(source, "variants");
  return freeze({
    declarations: freezeRecord(normalized),
    name,
    variants:
      variantsValue === undefined
        ? Object.freeze([])
        : parseTailwindNameList(variantsValue, `${label}.variants`),
  });
}

function parseTailwindVariants(
  value: unknown,
  label: string,
): readonly TailwindVariantDeclaration[] {
  const source = record(value, label);
  const variants: TailwindVariantDeclaration[] = [];
  for (const name of [...ownKeys(source)].toSorted()) {
    const selector = string(property(source, name), `${label}.${name}`);
    if (selector.length === 0 || selector.length > MAX_SELECTOR_LENGTH)
      invalid("a bounded variant selector", selector);
    text(selector, `${label}.${name}`);
    variants.push(freeze({ name: parseUtilityName(name, `${label} name`), selector }));
  }
  return Object.freeze(variants);
}

export function parseTailwindNameList(value: unknown, label: string): readonly string[] {
  const values = typeof value === "string" ? [value] : array(value, label);
  if (values.length > MAX_SAFELIST_ENTRIES) limit(`${label} count`, values.length);
  return Object.freeze(values.map((entry, index) => parseUtilityName(entry, `${label}[${index}]`)));
}

export function parseUtilityName(value: unknown, label: string): string {
  const name = string(value, label);
  if (name.length === 0 || name.length > MAX_UTILITY_NAME_LENGTH || /\s/u.test(name)) {
    invalid(`a bounded utility name without whitespace`, name);
  }
  text(name, label);
  return name;
}

function validatePluginId(value: string, label: string): void {
  if (value.length === 0 || value.length > MAX_SELECTOR_LENGTH)
    invalid(`a bounded ${label} identifier`, value);
  text(value, label);
}
