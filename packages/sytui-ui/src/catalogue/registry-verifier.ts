import {
  COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
  COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
  COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
} from "@sytui/spec";
import { CATALOGUE_RECIPE_PRECEDENCE } from "./registry-support.ts";
import { CATALOGUE_TRUSTED_HASHES } from "./trusted.ts";
import { sha256Hex } from "./sha256.ts";
import {
  CATALOGUE_EVENTS,
  CATALOGUE_GROUPS,
  CURRENT_CATALOGUE_REVISION,
  LEGACY_CATALOGUE_REVISION,
  LEGACY_SPEC_COMPONENT_KEYS,
  MAX_SNAPSHOT_ARRAY_LENGTH,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_NODES,
  MAX_SNAPSHOT_STRINGS,
  RUNTIME_COMPONENT_KEYS,
  RUNTIME_CONTRACT_KEYS,
  RUNTIME_EXAMPLE_KEYS,
  RUNTIME_MANIFEST_KEYS,
  SPEC_COMPONENT_KEYS,
  SPEC_EXAMPLE_KEYS,
  SPEC_MANIFEST_KEYS,
  SPEC_RECIPE_KEYS,
  UTF8_ENCODER,
  type LegacySpecComponentValue,
  type SnapshotBudget,
  type SnapshotJsonObject,
  type SnapshotJsonValue,
  type SpecComponentValue,
  type SpecExampleValue,
  type SpecRecipeValue,
  type VerifiedRuntimeContract,
} from "./registry-verifier-types.ts";

/** Verify a runtime or persisted catalogue manifest without trusting unknown input. */
export function verifyCatalogueHashValue(value: unknown): boolean {
  try {
    const budget = createSnapshotBudget();
    if (hasManifestShape(value, RUNTIME_MANIFEST_KEYS)) {
      const manifest = readExactRecord(value, RUNTIME_MANIFEST_KEYS, budget);
      return manifest === undefined ? false : verifyRuntimeManifest(manifest, budget);
    }
    if (hasManifestShape(value, SPEC_MANIFEST_KEYS)) {
      const manifest = readExactRecord(value, SPEC_MANIFEST_KEYS, budget);
      return manifest === undefined ? false : verifySpecManifest(manifest, budget);
    }
    return false;
  } catch {
    return false;
  }
}

function verifyRuntimeManifest(
  value: Readonly<Record<string, unknown>>,
  budget: SnapshotBudget,
): boolean {
  const revision = readString(value.revision, budget, false);
  if (revision === undefined || !isSupportedRevision(revision)) return false;
  const hash = readString(value.hash, budget, false);
  if (hash === undefined || !isHash(hash)) return false;
  const rawComponents = readArray(value.components, budget);
  if (rawComponents === undefined || rawComponents.length === 0) return false;

  const components: SpecComponentValue[] = [];
  if (!readRuntimeComponents(rawComponents, components, budget)) return false;
  const canonical =
    revision === LEGACY_CATALOGUE_REVISION
      ? canonicalLegacyJson(revision, components)
      : canonicalCurrentJson(revision, components);
  return verifyTrustedDigest(revision, hash, canonical, budget);
}

function verifySpecManifest(
  value: Readonly<Record<string, unknown>>,
  budget: SnapshotBudget,
): boolean {
  const revision = readString(value.revision, budget, false);
  if (revision === undefined || !isSupportedRevision(revision)) return false;
  const contractId = readString(value.contractId, budget, false);
  const hashAlgorithm = readString(value.hashAlgorithm, budget, false);
  const digestScope = readString(value.digestScope, budget, false);
  const hash = readString(value.hash, budget, false);
  if (
    contractId !== COMPONENT_CATALOGUE_METADATA_CONTRACT_ID ||
    hashAlgorithm !== COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM ||
    digestScope !== COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE ||
    hash === undefined ||
    !isHash(hash)
  ) {
    return false;
  }
  const rawComponents = readArray(value.components, budget);
  if (rawComponents === undefined || rawComponents.length === 0) return false;

  if (revision === LEGACY_CATALOGUE_REVISION) {
    const components: LegacySpecComponentValue[] = [];
    if (!readLegacySpecComponents(rawComponents, components, budget)) return false;
    const canonical = canonicalLegacyJson(revision, components);
    return verifyTrustedDigest(revision, hash, canonical, budget);
  }

  const components: SpecComponentValue[] = [];
  if (!readSpecComponents(rawComponents, components, budget)) return false;
  const canonical = canonicalCurrentJson(revision, components);
  return verifyTrustedDigest(revision, hash, canonical, budget);
}

function readRuntimeComponents(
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

function readSpecComponents(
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

function readLegacySpecComponents(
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

function canonicalCurrentJson(revision: string, components: readonly SpecComponentValue[]): string {
  return JSON.stringify(
    safeObject([
      ["contractId", COMPONENT_CATALOGUE_METADATA_CONTRACT_ID],
      ["revision", revision],
      ["hashAlgorithm", COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM],
      ["digestScope", COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE],
      ["components", canonicalArray(components.map(canonicalComponent))],
    ]),
  );
}

function canonicalLegacyJson(
  revision: string,
  components: readonly LegacySpecComponentValue[],
): string {
  return JSON.stringify(
    safeObject([
      ["components", canonicalArray(components.map(canonicalLegacyComponent))],
      ["revision", revision],
    ]),
  );
}

function canonicalComponent(value: SpecComponentValue): Readonly<Record<string, unknown>> {
  return safeObject([
    ["name", value.name],
    ["aliases", canonicalArray(value.aliases)],
    ["group", value.group],
    ["description", value.description],
    ["props", canonicalArray(value.props)],
    ["states", canonicalArray(value.states)],
    ["parts", canonicalArray(value.parts)],
    ["dataAttributes", canonicalArray(value.dataAttributes)],
    ["events", canonicalArray(value.events)],
    ["semantics", canonicalArray(value.semantics)],
    [
      "recipes",
      safeObject([
        ["default", value.recipes.default],
        ["precedence", canonicalArray(value.recipes.precedence)],
      ]),
    ],
    [
      "examples",
      canonicalArray(
        value.examples.map((example) =>
          safeObject([
            ["id", example.id],
            ["props", example.props],
            ["source", example.source],
            ["title", example.title],
          ]),
        ),
      ),
    ],
  ]);
}

function canonicalLegacyComponent(
  value: LegacySpecComponentValue,
): Readonly<Record<string, unknown>> {
  return safeObject([
    ["name", value.name],
    ["aliases", canonicalArray(value.aliases)],
    ["group", value.group],
    ["props", canonicalArray(value.props)],
    ["states", canonicalArray(value.states)],
    ["parts", canonicalArray(value.parts)],
    ["dataAttributes", canonicalArray(value.dataAttributes)],
    ["events", canonicalArray(value.events)],
    ["semantics", canonicalArray(value.semantics)],
    [
      "recipes",
      safeObject([
        ["default", value.recipes.default],
        ["precedence", canonicalArray(value.recipes.precedence)],
      ]),
    ],
  ]);
}

function verifyTrustedDigest(
  revision: string,
  hash: string,
  canonical: string,
  budget: SnapshotBudget,
): boolean {
  const trustedHash = Object.prototype.hasOwnProperty.call(CATALOGUE_TRUSTED_HASHES, revision)
    ? CATALOGUE_TRUSTED_HASHES[revision]
    : undefined;
  if (trustedHash === undefined || hash !== trustedHash) return false;
  if (!addBytes(budget, UTF8_ENCODER.encode(canonical).byteLength)) return false;
  return sha256Hex(canonical) === hash;
}

function createSnapshotBudget(): SnapshotBudget {
  return { seen: new WeakSet<object>(), nodes: 0, strings: 0, bytes: 0 };
}

function hasManifestShape(value: unknown, expected: readonly string[]): boolean {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length) return false;
  const allowed = new Set(expected);
  return keys.every((key) => typeof key === "string" && allowed.has(key));
}

function readExactRecord(
  value: unknown,
  expected: readonly string[],
  budget: SnapshotBudget,
): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainObject(value) || !enterNode(value, budget)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length) return undefined;
  const allowed = new Set(expected);
  const record: Record<string, unknown> = {};
  Object.setPrototypeOf(record, null);
  for (const key of keys) {
    if (typeof key !== "string" || !allowed.has(key)) return undefined;
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    record[key] = descriptor.value;
  }
  return record;
}

function readAnyRecord(
  value: object,
  budget: SnapshotBudget,
  depth = 0,
): Readonly<Record<string, SnapshotJsonValue>> | undefined {
  if (!isPlainObject(value) || !enterNode(value, budget)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length > MAX_SNAPSHOT_ARRAY_LENGTH) return undefined;
  const entries: [string, SnapshotJsonValue][] = [];
  for (const key of keys) {
    if (typeof key !== "string") return undefined;
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    const nested = readJsonValue(descriptor.value, budget, depth + 1);
    if (nested === undefined) return undefined;
    entries.push([key, nested]);
  }
  return safeJsonObject(entries);
}

function readArray(value: unknown, budget: SnapshotBudget): readonly unknown[] | undefined {
  if (!Array.isArray(value) || !isPlainArray(value) || !enterNode(value, budget)) return undefined;
  const lengthDescriptor = readOwnDataDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    lengthDescriptor.enumerable ||
    lengthDescriptor.configurable ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_SNAPSHOT_ARRAY_LENGTH ||
    !samePropertyValue(value, "length", lengthDescriptor.value)
  ) {
    return undefined;
  }
  const length = lengthDescriptor.value;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1 || !consumeString("length", budget)) return undefined;
  const entries: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    entries.push(descriptor.value);
  }
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !isArrayIndexKey(key, length)) return undefined;
  }
  return entries;
}

function readStringArray(
  value: unknown,
  budget: SnapshotBudget,
  allowEmpty: boolean,
): readonly string[] | undefined {
  const values = readArray(value, budget);
  if (values === undefined || (!allowEmpty && values.length === 0)) return undefined;
  const strings: string[] = [];
  for (const entry of values) {
    const string = readString(entry, budget, false);
    if (string === undefined) return undefined;
    strings.push(string);
  }
  return safeArray(strings);
}

function readJsonRecord(
  value: unknown,
  budget: SnapshotBudget,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = readAnyRecord(value, budget);
  return record;
}

function readJsonValue(
  value: unknown,
  budget: SnapshotBudget,
  depth: number,
): SnapshotJsonValue | undefined {
  if (depth > 8) return undefined;
  if (value === null) return addBytes(budget, 4) ? null : undefined;
  if (typeof value === "string") return consumeString(value, budget) ? value : undefined;
  if (typeof value === "boolean") return addBytes(budget, value ? 4 : 5) ? value : undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    const encoded = JSON.stringify(value);
    return encoded !== undefined && addBytes(budget, UTF8_ENCODER.encode(encoded).byteLength)
      ? value
      : undefined;
  }
  if (Array.isArray(value)) {
    const values = readArray(value, budget);
    if (values === undefined) return undefined;
    const nested: SnapshotJsonValue[] = [];
    for (const entry of values) {
      const item = readJsonValue(entry, budget, depth + 1);
      if (item === undefined) return undefined;
      nested.push(item);
    }
    return canonicalArray(nested);
  }
  if (typeof value !== "object") return undefined;
  return readAnyRecord(value, budget, depth);
}

function readString(
  value: unknown,
  budget: SnapshotBudget,
  allowEmpty: boolean,
): string | undefined {
  return typeof value === "string" &&
    (allowEmpty || value.length > 0) &&
    consumeString(value, budget)
    ? value
    : undefined;
}

function readNullableString(value: unknown, budget: SnapshotBudget): string | null | undefined {
  if (value === null) return addBytes(budget, 4) ? null : undefined;
  return readString(value, budget, true);
}

function consumeString(value: string, budget: SnapshotBudget): boolean {
  if (budget.strings >= MAX_SNAPSHOT_STRINGS || value.length > MAX_SNAPSHOT_BYTES) return false;
  const bytes = UTF8_ENCODER.encode(value).byteLength;
  if (!addBytes(budget, bytes)) return false;
  budget.strings += 1;
  return true;
}

function addBytes(budget: SnapshotBudget, bytes: number): boolean {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || budget.bytes > MAX_SNAPSHOT_BYTES - bytes) {
    return false;
  }
  budget.bytes += bytes;
  return true;
}

function enterNode(value: object, budget: SnapshotBudget): boolean {
  if (budget.nodes >= MAX_SNAPSHOT_NODES || budget.seen.has(value)) return false;
  budget.seen.add(value);
  budget.nodes += 1;
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype;
}

function isPlainArray(value: readonly unknown[]): boolean {
  return Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Array.prototype;
}

interface OwnDataDescriptor {
  readonly configurable: boolean;
  readonly enumerable: boolean;
  readonly value: unknown;
}

function readOwnDataDescriptor(value: object, key: string): OwnDataDescriptor | undefined {
  const descriptor: unknown = Object.getOwnPropertyDescriptor(value, key);
  if (!isRecord(descriptor) || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
    return undefined;
  }
  const configurable = descriptor.configurable;
  const enumerable = descriptor.enumerable;
  if (typeof configurable !== "boolean" || typeof enumerable !== "boolean") return undefined;
  return { configurable, enumerable, value: descriptor.value };
}

function samePropertyValue(value: object, key: string, expected: unknown): boolean {
  return Object.is(Reflect.get(value, key), expected);
}

function isArrayIndexKey(value: string, length: number): boolean {
  const index = Number(value);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === value;
}

function safeArray<T>(values: readonly T[]): T[] {
  return [...values];
}

function canonicalArray<T>(values: readonly T[]): T[] {
  const result = [...values];
  Object.setPrototypeOf(result, null);
  return result;
}

function safeObject(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  Object.setPrototypeOf(result, null);
  for (const [key, value] of entries) {
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
  return result;
}

function safeJsonObject(
  entries: readonly (readonly [string, SnapshotJsonValue])[],
): SnapshotJsonObject {
  const result: SnapshotJsonObject = {};
  Object.setPrototypeOf(result, null);
  for (const [key, value] of entries) {
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
  return result;
}

function isSupportedRevision(value: string): boolean {
  return value === LEGACY_CATALOGUE_REVISION || value === CURRENT_CATALOGUE_REVISION;
}

function isHash(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
