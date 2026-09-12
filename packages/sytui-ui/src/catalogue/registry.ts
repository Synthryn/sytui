import { DEFINITIONS } from "./definitions.ts";
import {
  COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
  COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
  COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
  COMPONENT_CATALOGUE_METADATA,
  COMPONENT_CATALOGUE_METADATA_HASH,
  COMPONENT_CATALOGUE_METADATA_REVISION,
} from "@sytui/spec";
import { CATALOGUE_RECIPE_PRECEDENCE, createCatalogueContract } from "./registry-support.ts";
import { CATALOGUE_TRUSTED_HASHES } from "./trusted.ts";
import type {
  CatalogueContract,
  CatalogueComponentEntry,
  CatalogueDefinition,
  CatalogueManifest,
} from "./registry-types.ts";

const RUNTIME_MANIFEST_KEYS = ["components", "hash", "revision"] as const;
const RUNTIME_COMPONENT_KEYS = [
  "aliases",
  "component",
  "contract",
  "description",
  "examples",
  "group",
  "name",
  "props",
  "states",
] as const;
const RUNTIME_CONTRACT_KEYS = [
  "dataAttributes",
  "defaultRecipe",
  "events",
  "parts",
  "recipePrecedence",
  "semantics",
  "states",
] as const;
const RUNTIME_EXAMPLE_KEYS = ["id", "props", "render", "source", "title"] as const;
const SPEC_MANIFEST_KEYS = [
  "components",
  "contractId",
  "digestScope",
  "hash",
  "hashAlgorithm",
  "revision",
] as const;
const SPEC_COMPONENT_KEYS = [
  "aliases",
  "dataAttributes",
  "description",
  "events",
  "examples",
  "group",
  "name",
  "parts",
  "props",
  "recipes",
  "semantics",
  "states",
] as const;
const SPEC_EXAMPLE_KEYS = ["id", "props", "source", "title"] as const;
const SPEC_RECIPE_KEYS = ["default", "precedence"] as const;
const CATALOGUE_GROUPS = new Set([
  "layout",
  "content",
  "forms",
  "navigation",
  "overlays",
  "feedback",
  "data",
  "agent",
]);
const CATALOGUE_EVENTS = new Set([
  "activate",
  "blur",
  "change",
  "close",
  "focus",
  "input",
  "open",
  "scroll",
  "select",
  "submit",
  "update",
]);

interface SpecManifestValue {
  readonly contractId: string;
  readonly revision: string;
  readonly hashAlgorithm: string;
  readonly digestScope: string;
  readonly hash: string;
  readonly components: readonly SpecComponentValue[];
}

interface SpecComponentValue {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly group: string;
  readonly description: string;
  readonly props: readonly string[];
  readonly states: readonly string[];
  readonly parts: readonly string[];
  readonly dataAttributes: readonly string[];
  readonly events: readonly string[];
  readonly semantics: readonly string[];
  readonly recipes: SpecRecipeValue;
  readonly examples: readonly SpecExampleValue[];
}

interface SpecRecipeValue {
  readonly default: string | null;
  readonly precedence: readonly string[];
}

interface SpecExampleValue {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly props: Readonly<Record<string, unknown>>;
}

/** The immutable revision of the public SyTUI component catalogue. */
export const CATALOGUE_REVISION = COMPONENT_CATALOGUE_METADATA_REVISION;
/** Alias that makes the versioned contract explicit at call sites. */
export const COMPONENT_CATALOGUE_REVISION = CATALOGUE_REVISION;
export { CATALOGUE_TRUSTED_HASHES } from "./trusted.ts";

export type {
  CatalogueContract,
  CatalogueComponentEntry,
  CatalogueDefinition,
  CatalogueEventName,
  CatalogueExample,
  CatalogueGroup,
  CatalogueManifest,
} from "./registry-types.ts";

export {
  CATALOGUE_RECIPE_PRECEDENCE,
  createCatalogueContract,
  registerCatalogueComponents,
} from "./registry-support.ts";

function canonicalDefinition(definition: CatalogueDefinition): Readonly<Record<string, unknown>> {
  const contract =
    definition.contract ??
    createCatalogueContract(definition.name, definition.group, definition.props, definition.states);
  return {
    name: definition.name,
    aliases: [...(definition.aliases ?? [])],
    group: definition.group,
    description: definition.description,
    props: [...definition.props],
    states: [...definition.states],
    parts: [...contract.parts],
    dataAttributes: [...contract.dataAttributes],
    events: [...contract.events],
    semantics: [...contract.semantics],
    recipes: {
      default: contract.defaultRecipe,
      precedence: [...contract.recipePrecedence],
    },
    examples: definition.examples.map(({ id, props, source, title }) => ({
      id,
      props,
      source,
      title,
    })),
  };
}

/** Return the canonical JSON used for catalogue integrity checks. */
export function catalogueCanonicalJson(
  definitions: readonly CatalogueDefinition[],
  revision: string = CATALOGUE_REVISION,
): string {
  const sorted = [...definitions].toSorted(compareDefinitions);
  return JSON.stringify({
    contractId: COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
    revision,
    hashAlgorithm: COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
    digestScope: COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
    components: sorted.map(canonicalDefinition),
  });
}

/** Compute the SHA-256 digest for canonical catalogue data without Node APIs. */
export function catalogueHash(
  definitions: readonly CatalogueDefinition[],
  revision: string = CATALOGUE_REVISION,
): string {
  return sha256Hex(catalogueCanonicalJson(definitions, revision));
}

/** Build a frozen manifest from reusable catalogue definitions. */
export function buildCatalogue(
  definitions: readonly CatalogueDefinition[],
  revision: string = CATALOGUE_REVISION,
): CatalogueManifest {
  if (!/^\d+\.\d+$/u.test(revision)) {
    throw new Error(`catalogue revision must be major.minor: ${revision}`);
  }
  const sorted = [...definitions].toSorted(compareDefinitions);
  const names = new Set<string>();
  for (const entry of sorted) {
    if (entry.name.length === 0 || names.has(entry.name)) {
      throw new Error(`catalogue component names must be unique: ${entry.name}`);
    }
    names.add(entry.name);
  }
  const aliases = new Set<string>();
  const components = sorted.map((entry) => {
    const entryAliases = [...(entry.aliases ?? [])];
    for (const alias of entryAliases) {
      if (alias.length === 0 || names.has(alias) || aliases.has(alias)) {
        throw new Error(`catalogue aliases must be unique: ${alias}`);
      }
      aliases.add(alias);
    }
    if (entry.props.length === 0 || entry.states.length === 0 || entry.examples.length === 0) {
      throw new Error(`catalogue component metadata is incomplete: ${entry.name}`);
    }
    const contract =
      entry.contract ?? createCatalogueContract(entry.name, entry.group, entry.props, entry.states);
    validateContract(entry.name, contract);
    validateGeneratedMetadata(entry, contract);
    return Object.freeze({
      ...entry,
      aliases: Object.freeze(entryAliases),
      contract: freezeContract(contract),
      examples: Object.freeze(
        entry.examples.map((example) =>
          deepFreeze({ ...example, props: deepFreeze({ ...example.props }) }),
        ),
      ),
      props: Object.freeze([...entry.props]),
      states: Object.freeze([...entry.states]),
    });
  });
  return Object.freeze({
    components: Object.freeze(components),
    hash: catalogueHash(definitions, revision),
    revision,
  });
}

function validateGeneratedMetadata(
  definition: CatalogueDefinition,
  contract: CatalogueContract,
): void {
  const metadata = COMPONENT_CATALOGUE_METADATA.find((entry) => entry.name === definition.name);
  if (metadata === undefined) return;
  if (
    metadata.group !== definition.group ||
    metadata.description !== definition.description ||
    !sameStrings(metadata.aliases, definition.aliases ?? []) ||
    !sameStrings(metadata.props, definition.props) ||
    !sameStrings(metadata.states, definition.states) ||
    !sameStrings(metadata.parts, contract.parts) ||
    !sameStrings(metadata.dataAttributes, contract.dataAttributes) ||
    !sameStrings(metadata.events, contract.events) ||
    !sameStrings(metadata.semantics, contract.semantics) ||
    metadata.recipes.default !== contract.defaultRecipe ||
    !sameStrings(metadata.recipes.precedence, contract.recipePrecedence) ||
    !sameExamples(metadata.examples, definition.examples)
  ) {
    throw new Error(`catalogue metadata is stale for ${definition.name}`);
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameExamples(
  left: readonly {
    id: string;
    title: string;
    source: string;
    props: Readonly<Record<string, unknown>>;
  }[],
  right: readonly {
    id: string;
    title: string;
    source: string;
    props: Readonly<Record<string, unknown>>;
  }[],
): boolean {
  return (
    left.length === right.length &&
    left.every((example, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        example.id === candidate.id &&
        example.title === candidate.title &&
        example.source === candidate.source &&
        JSON.stringify(example.props) === JSON.stringify(candidate.props)
      );
    })
  );
}

function validateContract(name: string, contract: CatalogueContract): void {
  if (
    contract.parts.length === 0 ||
    contract.states.length === 0 ||
    contract.dataAttributes.length === 0 ||
    contract.semantics.length === 0
  ) {
    throw new Error(`catalogue component contract is incomplete: ${name}`);
  }
  const allText = [
    ...contract.parts,
    ...contract.states,
    ...contract.dataAttributes,
    ...contract.events,
    ...contract.semantics,
  ];
  if (allText.some((value) => value.trim().length === 0)) {
    throw new Error(`catalogue component contract contains an empty value: ${name}`);
  }
  if (contract.dataAttributes.some((value) => !/^data-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value))) {
    throw new Error(`catalogue component contract has an invalid data attribute: ${name}`);
  }
  if (
    contract.recipePrecedence.length !== CATALOGUE_RECIPE_PRECEDENCE.length ||
    contract.recipePrecedence.some((value, index) => value !== CATALOGUE_RECIPE_PRECEDENCE[index])
  ) {
    throw new Error(`catalogue component contract has unsupported recipe precedence: ${name}`);
  }
}

function freezeContract(contract: CatalogueContract): CatalogueContract {
  const recipePrecedence: CatalogueContract["recipePrecedence"] = [
    contract.recipePrecedence[0],
    contract.recipePrecedence[1],
    contract.recipePrecedence[2],
    contract.recipePrecedence[3],
  ];
  Object.freeze(recipePrecedence);
  return Object.freeze({
    ...contract,
    dataAttributes: Object.freeze([...contract.dataAttributes]),
    events: Object.freeze([...contract.events]),
    parts: Object.freeze([...contract.parts]),
    recipePrecedence,
    semantics: Object.freeze([...contract.semantics]),
    states: Object.freeze([...contract.states]),
  });
}

function deepFreeze<T>(value: T): T {
  if (!isRecord(value) || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

function compareDefinitions(left: CatalogueDefinition, right: CatalogueDefinition): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

function sha256Hex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const schedule = new Uint32Array(64);
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      schedule[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const s0Word = wordAt(schedule, index - 15);
      const s1Word = wordAt(schedule, index - 2);
      const s0 = rotateRight(s0Word, 7) ^ rotateRight(s0Word, 18) ^ (s0Word >>> 3);
      const s1 = rotateRight(s1Word, 17) ^ rotateRight(s1Word, 19) ^ (s1Word >>> 10);
      schedule[index] =
        (wordAt(schedule, index - 16) + s0 + wordAt(schedule, index - 7) + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + wordAt(SHA256_K, index) + wordAt(schedule, index)) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + temp1) >>> 0, c, b, a, (temp1 + temp2) >>> 0];
    }
    const words = [a, b, c, d, e, f, g, h];
    for (let index = 0; index < hash.length; index += 1) {
      hash[index] = (wordAt(hash, index) + wordAt(words, index)) >>> 0;
    }
  }
  return hash.map((word) => word.toString(16).padStart(8, "0")).join("");
}

function rotateRight(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift));
}

function wordAt(words: readonly number[] | Uint32Array, index: number): number {
  const word = words[index];
  if (word === undefined) throw new Error("catalogue hash schedule is incomplete");
  return word;
}

export const CATALOGUE_MANIFEST = buildCatalogue(DEFINITIONS);
if (CATALOGUE_MANIFEST.hash !== COMPONENT_CATALOGUE_METADATA_HASH) {
  throw new Error("component catalogue metadata projection is stale");
}
export const CATALOGUE = CATALOGUE_MANIFEST.components;
export const COMPONENT_CATALOGUE = CATALOGUE;
export const CATALOGUE_HASH = CATALOGUE_MANIFEST.hash;
export const COMPONENT_CATALOGUE_HASH = CATALOGUE_HASH;

/** Find a component by canonical name or declared alias. */
export function getCatalogueComponent(name: string): CatalogueComponentEntry | undefined {
  return CATALOGUE.find((entry) => entry.name === name || entry.aliases.includes(name));
}

/** Find the stable headless contract by canonical name or alias. */
export function getCatalogueContract(name: string): CatalogueContract | undefined {
  return getCatalogueComponent(name)?.contract;
}

/** Verify a runtime or persisted catalogue manifest without trusting unknown input. */
export function verifyCatalogueHash(value: unknown = CATALOGUE_MANIFEST): boolean {
  try {
    if (isSpecManifest(value)) {
      const trustedHash = CATALOGUE_TRUSTED_HASHES[value.revision];
      return (
        trustedHash !== undefined &&
        value.hash === trustedHash &&
        value.hash === sha256Hex(canonicalSpecJson(value))
      );
    }
    if (!isRuntimeManifest(value)) return false;
    const trustedHash = CATALOGUE_TRUSTED_HASHES[value.revision];
    return (
      trustedHash !== undefined &&
      value.hash === trustedHash &&
      value.hash === catalogueHash(value.components, value.revision)
    );
  } catch {
    return false;
  }
}

function canonicalSpecJson(value: SpecManifestValue): string {
  return JSON.stringify({
    contractId: value.contractId,
    revision: value.revision,
    hashAlgorithm: value.hashAlgorithm,
    digestScope: value.digestScope,
    components: value.components,
  });
}

function isRuntimeManifest(value: unknown): value is CatalogueManifest {
  if (!isRecord(value) || !hasExactKeys(value, RUNTIME_MANIFEST_KEYS)) return false;
  if (!isRevision(value.revision) || !isHash(value.hash) || !isUnknownArray(value.components)) {
    return false;
  }
  if (value.components.length === 0 || value.components.length > 256) return false;
  const names = new Set<string>();
  const aliases = new Set<string>();
  const components: CatalogueComponentEntry[] = [];
  for (const component of value.components) {
    if (!isRuntimeComponent(component)) return false;
    if (names.has(component.name)) return false;
    names.add(component.name);
    components.push(component);
  }
  for (const component of components) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) return false;
      aliases.add(alias);
    }
  }
  return true;
}

function isRuntimeComponent(value: unknown): value is CatalogueComponentEntry {
  if (!isRecord(value) || !hasExactKeys(value, RUNTIME_COMPONENT_KEYS)) return false;
  return (
    typeof value.name === "string" &&
    value.name.length > 0 &&
    isStringArray(value.aliases, true) &&
    typeof value.component === "function" &&
    typeof value.description === "string" &&
    isStringArray(value.props, false) &&
    isStringArray(value.states, false) &&
    Array.isArray(value.examples) &&
    value.examples.length > 0 &&
    value.examples.length <= 256 &&
    value.examples.every(isRuntimeExample) &&
    isRuntimeContract(value.contract)
  );
}

function isRuntimeContract(value: unknown): value is CatalogueContract {
  if (!isRecord(value) || !hasExactKeys(value, RUNTIME_CONTRACT_KEYS)) return false;
  return (
    isStringArray(value.parts, false) &&
    isStringArray(value.states, false) &&
    isStringArray(value.dataAttributes, false) &&
    isStringArray(value.events, true) &&
    isStringArray(value.semantics, false) &&
    (value.defaultRecipe === null || typeof value.defaultRecipe === "string") &&
    isStringArray(value.recipePrecedence, false) &&
    sameStrings(value.recipePrecedence, CATALOGUE_RECIPE_PRECEDENCE)
  );
}

function isRuntimeExample(value: unknown): boolean {
  if (!isRecord(value) || !hasExactKeys(value, RUNTIME_EXAMPLE_KEYS)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.source === "string" &&
    typeof value.render === "function" &&
    isJsonRecord(value.props)
  );
}

function isSpecManifest(value: unknown): value is SpecManifestValue {
  if (!isRecord(value) || !hasExactKeys(value, SPEC_MANIFEST_KEYS)) return false;
  if (
    value.contractId !== COMPONENT_CATALOGUE_METADATA_CONTRACT_ID ||
    value.hashAlgorithm !== COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM ||
    value.digestScope !== COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE ||
    !isRevision(value.revision) ||
    !isHash(value.hash) ||
    !isUnknownArray(value.components) ||
    value.components.length === 0 ||
    value.components.length > 256
  ) {
    return false;
  }
  const names = new Set<string>();
  const aliases = new Set<string>();
  const components: SpecComponentValue[] = [];
  for (const component of value.components) {
    if (!isSpecComponent(component)) return false;
    if (names.has(component.name)) return false;
    names.add(component.name);
    components.push(component);
  }
  for (const component of components) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) return false;
      aliases.add(alias);
    }
  }
  return true;
}

function isSpecComponent(value: unknown): value is SpecComponentValue {
  if (!isRecord(value) || !hasExactKeys(value, SPEC_COMPONENT_KEYS)) return false;
  return (
    typeof value.name === "string" &&
    value.name.length > 0 &&
    isStringArray(value.aliases, true) &&
    typeof value.group === "string" &&
    CATALOGUE_GROUPS.has(value.group) &&
    typeof value.description === "string" &&
    isStringArray(value.props, false) &&
    isStringArray(value.states, false) &&
    isStringArray(value.parts, false) &&
    isStringArray(value.dataAttributes, false) &&
    isStringArray(value.events, true) &&
    value.events.every((event) => CATALOGUE_EVENTS.has(event)) &&
    isStringArray(value.semantics, false) &&
    isSpecRecipe(value.recipes) &&
    Array.isArray(value.examples) &&
    value.examples.length > 0 &&
    value.examples.length <= 256 &&
    value.examples.every(isSpecExample)
  );
}

function isSpecRecipe(value: unknown): value is SpecRecipeValue {
  if (!isRecord(value) || !hasExactKeys(value, SPEC_RECIPE_KEYS)) return false;
  return (
    (value.default === null || typeof value.default === "string") &&
    isStringArray(value.precedence, false) &&
    sameStrings(value.precedence, CATALOGUE_RECIPE_PRECEDENCE)
  );
}

function isSpecExample(value: unknown): value is SpecExampleValue {
  if (!isRecord(value) || !hasExactKeys(value, SPEC_EXAMPLE_KEYS)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.source === "string" &&
    isJsonRecord(value.props)
  );
}

function isStringArray(value: unknown, allowEmpty: boolean): value is readonly string[] {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.length <= 256 &&
    value.every((entry) => typeof entry === "string" && entry.length > 0)
  );
}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && /^\d+\.\d+$/u.test(value);
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function isJsonRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return isRecord(value) && isJsonValue(value, 0, { count: 0 });
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isJsonValue(value: unknown, depth: number, budget: { count: number }): boolean {
  if (depth > 8 || budget.count++ > 4096) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.length <= 256 && value.every((entry) => isJsonValue(entry, depth + 1, budget));
  }
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 256 && keys.every((key) => isJsonValue(value[key], depth + 1, budget));
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted(compareDefinitionsByName);
  const allowed = [...expected].toSorted(compareDefinitionsByName);
  return actual.length === allowed.length && actual.every((key, index) => key === allowed[index]);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareDefinitionsByName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
