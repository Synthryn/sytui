import { CATALOGUE_RECIPE_PRECEDENCE } from "./registry-support.ts";
import {
  hasManifestShape,
  readArray,
  readExactRecord,
  readJsonRecord,
  readNullableString,
  readString,
  readStringArray,
  safeArray,
} from "./registry-verifier-bounded-json.ts";
import {
  CATALOGUE_EVENTS,
  CATALOGUE_GROUPS,
  LEGACY_SPEC_COMPONENT_KEYS,
  MAX_SNAPSHOT_ARRAY_LENGTH,
  RUNTIME_COMPONENT_KEYS,
  RUNTIME_CONTRACT_KEYS,
  RUNTIME_EXAMPLE_KEYS,
  RUNTIME_MANIFEST_KEYS,
  SPEC_COMPONENT_KEYS,
  SPEC_EXAMPLE_KEYS,
  SPEC_MANIFEST_KEYS,
  SPEC_RECIPE_KEYS,
  type LegacySpecComponentValue,
  type SnapshotBudget,
  type SpecComponentValue,
  type SpecExampleValue,
  type SpecRecipeValue,
  type VerifiedRuntimeContract,
} from "./registry-verifier-types.ts";

export type ManifestRecord =
  | Readonly<{
      readonly kind: "runtime";
      readonly value: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      readonly kind: "spec";
      readonly value: Readonly<Record<string, unknown>>;
    }>;

export function readManifestRecord(
  value: unknown,
  budget: SnapshotBudget,
): ManifestRecord | undefined {
  if (hasManifestShape(value, RUNTIME_MANIFEST_KEYS)) {
    const record = readExactRecord(value, RUNTIME_MANIFEST_KEYS, budget);
    return record === undefined ? undefined : { kind: "runtime", value: record };
  }
  if (hasManifestShape(value, SPEC_MANIFEST_KEYS)) {
    const record = readExactRecord(value, SPEC_MANIFEST_KEYS, budget);
    return record === undefined ? undefined : { kind: "spec", value: record };
  }
  return undefined;
}

export function readRuntimeComponents(
  values: readonly unknown[],
  output: SpecComponentValue[],
  budget: SnapshotBudget,
): boolean {
  const names = new Set<string>();
  const aliases = new Set<string>();
  if (values.length > MAX_SNAPSHOT_ARRAY_LENGTH) return false;
  for (const value of values) {
    const component = readRuntimeComponent(value, budget);
    if (component === undefined || names.has(component.name)) return false;
    names.add(component.name);
    output.push(component);
  }
  for (const component of output) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) return false;
      aliases.add(alias);
    }
  }
  return true;
}

export function readSpecComponents(
  values: readonly unknown[],
  output: SpecComponentValue[],
  budget: SnapshotBudget,
): boolean {
  const names = new Set<string>();
  const aliases = new Set<string>();
  if (values.length > MAX_SNAPSHOT_ARRAY_LENGTH) return false;
  for (const value of values) {
    const component = readSpecComponent(value, budget);
    if (component === undefined || names.has(component.name)) return false;
    names.add(component.name);
    output.push(component);
  }
  for (const component of output) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) return false;
      aliases.add(alias);
    }
  }
  return true;
}

export function readLegacySpecComponents(
  values: readonly unknown[],
  output: LegacySpecComponentValue[],
  budget: SnapshotBudget,
): boolean {
  const names = new Set<string>();
  const aliases = new Set<string>();
  if (values.length > MAX_SNAPSHOT_ARRAY_LENGTH) return false;
  for (const value of values) {
    const component = readLegacySpecComponent(value, budget);
    if (component === undefined || names.has(component.name)) return false;
    names.add(component.name);
    output.push(component);
  }
  for (const component of output) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) return false;
      aliases.add(alias);
    }
  }
  return true;
}

function readRuntimeComponent(
  value: unknown,
  budget: SnapshotBudget,
): SpecComponentValue | undefined {
  const record = readExactRecord(value, RUNTIME_COMPONENT_KEYS, budget);
  if (record === undefined || typeof record.component !== "function") return undefined;
  const name = readString(record.name, budget, false);
  const aliases = readStringArray(record.aliases, budget, true);
  const group = readString(record.group, budget, false);
  const description = readString(record.description, budget, true);
  const props = readStringArray(record.props, budget, false);
  const states = readStringArray(record.states, budget, false);
  const contract = readRuntimeContract(record.contract, budget);
  const examples = readRuntimeExamples(record.examples, budget);
  if (
    name === undefined ||
    aliases === undefined ||
    group === undefined ||
    description === undefined ||
    props === undefined ||
    states === undefined ||
    contract === undefined ||
    examples === undefined ||
    !CATALOGUE_GROUPS.has(group)
  ) {
    return undefined;
  }
  return {
    name,
    aliases,
    group,
    description,
    props,
    states,
    parts: contract.parts,
    dataAttributes: contract.dataAttributes,
    events: contract.events,
    semantics: contract.semantics,
    recipes: {
      default: contract.defaultRecipe,
      precedence: contract.recipePrecedence,
    },
    examples,
  };
}

function readRuntimeContract(
  value: unknown,
  budget: SnapshotBudget,
): VerifiedRuntimeContract | undefined {
  const record = readExactRecord(value, RUNTIME_CONTRACT_KEYS, budget);
  if (record === undefined) return undefined;
  const parts = readStringArray(record.parts, budget, false);
  const states = readStringArray(record.states, budget, false);
  const dataAttributes = readStringArray(record.dataAttributes, budget, false);
  const events = readStringArray(record.events, budget, true);
  const semantics = readStringArray(record.semantics, budget, false);
  const recipePrecedence = readStringArray(record.recipePrecedence, budget, false);
  const defaultRecipe = readNullableString(record.defaultRecipe, budget);
  if (
    parts === undefined ||
    states === undefined ||
    dataAttributes === undefined ||
    events === undefined ||
    semantics === undefined ||
    recipePrecedence === undefined ||
    defaultRecipe === undefined ||
    !sameStrings(recipePrecedence, CATALOGUE_RECIPE_PRECEDENCE)
  ) {
    return undefined;
  }
  return {
    parts,
    states,
    dataAttributes,
    events,
    semantics,
    defaultRecipe,
    recipePrecedence,
  };
}

function readRuntimeExamples(
  value: unknown,
  budget: SnapshotBudget,
): readonly SpecExampleValue[] | undefined {
  const values = readArray(value, budget);
  if (values === undefined || values.length === 0) return undefined;
  const examples: SpecExampleValue[] = [];
  for (const entry of values) {
    const record = readExactRecord(entry, RUNTIME_EXAMPLE_KEYS, budget);
    if (record === undefined || typeof record.render !== "function") return undefined;
    const example = readExampleFields(record, budget);
    if (example === undefined) return undefined;
    examples.push(example);
  }
  return examples;
}

function readSpecComponent(value: unknown, budget: SnapshotBudget): SpecComponentValue | undefined {
  const record = readExactRecord(value, SPEC_COMPONENT_KEYS, budget);
  if (record === undefined) return undefined;
  const name = readString(record.name, budget, false);
  const aliases = readStringArray(record.aliases, budget, true);
  const group = readString(record.group, budget, false);
  const description = readString(record.description, budget, true);
  const props = readStringArray(record.props, budget, false);
  const states = readStringArray(record.states, budget, false);
  const parts = readStringArray(record.parts, budget, false);
  const dataAttributes = readStringArray(record.dataAttributes, budget, false);
  const events = readStringArray(record.events, budget, true);
  const semantics = readStringArray(record.semantics, budget, false);
  const recipes = readSpecRecipe(record.recipes, budget);
  const examples = readSpecExamples(record.examples, budget);
  if (
    name === undefined ||
    aliases === undefined ||
    group === undefined ||
    !CATALOGUE_GROUPS.has(group) ||
    description === undefined ||
    props === undefined ||
    states === undefined ||
    parts === undefined ||
    dataAttributes === undefined ||
    events === undefined ||
    events.some((event) => !CATALOGUE_EVENTS.has(event)) ||
    semantics === undefined ||
    recipes === undefined ||
    examples === undefined
  ) {
    return undefined;
  }
  return {
    name,
    aliases,
    group,
    description,
    props,
    states,
    parts,
    dataAttributes,
    events,
    semantics,
    recipes,
    examples,
  };
}

function readLegacySpecComponent(
  value: unknown,
  budget: SnapshotBudget,
): LegacySpecComponentValue | undefined {
  const record = readExactRecord(value, LEGACY_SPEC_COMPONENT_KEYS, budget);
  if (record === undefined) return undefined;
  const name = readString(record.name, budget, false);
  const aliases = readStringArray(record.aliases, budget, true);
  const group = readString(record.group, budget, false);
  const props = readStringArray(record.props, budget, false);
  const states = readStringArray(record.states, budget, false);
  const parts = readStringArray(record.parts, budget, false);
  const dataAttributes = readStringArray(record.dataAttributes, budget, false);
  const events = readStringArray(record.events, budget, true);
  const semantics = readStringArray(record.semantics, budget, false);
  const recipes = readSpecRecipe(record.recipes, budget);
  if (
    name === undefined ||
    aliases === undefined ||
    group === undefined ||
    !CATALOGUE_GROUPS.has(group) ||
    props === undefined ||
    states === undefined ||
    parts === undefined ||
    dataAttributes === undefined ||
    events === undefined ||
    events.some((event) => !CATALOGUE_EVENTS.has(event)) ||
    semantics === undefined ||
    recipes === undefined
  ) {
    return undefined;
  }
  return {
    name,
    aliases,
    group,
    props,
    states,
    parts,
    dataAttributes,
    events,
    semantics,
    recipes,
  };
}

function readSpecRecipe(value: unknown, budget: SnapshotBudget): SpecRecipeValue | undefined {
  const record = readExactRecord(value, SPEC_RECIPE_KEYS, budget);
  if (record === undefined) return undefined;
  const defaultRecipe = readNullableString(record.default, budget);
  const precedence = readStringArray(record.precedence, budget, false);
  if (
    defaultRecipe === undefined ||
    precedence === undefined ||
    !sameStrings(precedence, CATALOGUE_RECIPE_PRECEDENCE)
  ) {
    return undefined;
  }
  return { default: defaultRecipe, precedence };
}

function readSpecExamples(
  value: unknown,
  budget: SnapshotBudget,
): readonly SpecExampleValue[] | undefined {
  const values = readArray(value, budget);
  if (values === undefined || values.length === 0) return undefined;
  const examples: SpecExampleValue[] = [];
  for (const entry of values) {
    const record = readExactRecord(entry, SPEC_EXAMPLE_KEYS, budget);
    if (record === undefined) return undefined;
    const example = readExampleFields(record, budget);
    if (example === undefined) return undefined;
    examples.push(example);
  }
  return safeArray(examples);
}

function readExampleFields(
  record: Readonly<Record<string, unknown>>,
  budget: SnapshotBudget,
): SpecExampleValue | undefined {
  const id = readString(record.id, budget, true);
  const title = readString(record.title, budget, true);
  const source = readString(record.source, budget, true);
  const props = readJsonRecord(record.props, budget);
  if (id === undefined || title === undefined || source === undefined || props === undefined) {
    return undefined;
  }
  return { id, title, source, props };
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
