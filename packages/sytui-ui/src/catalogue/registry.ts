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
import { verifyCatalogueHashValue } from "./registry-verifier.ts";
import { sha256Hex } from "./sha256.ts";
import type {
  CatalogueContract,
  CatalogueComponentEntry,
  CatalogueDefinition,
  CatalogueManifest,
} from "./registry-types.ts";

const LEGACY_CATALOGUE_REVISION = "0.24";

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

function canonicalLegacyDefinition(
  definition: CatalogueDefinition,
): Readonly<Record<string, unknown>> {
  const contract =
    definition.contract ??
    createCatalogueContract(definition.name, definition.group, definition.props, definition.states);
  return {
    name: definition.name,
    aliases: [...(definition.aliases ?? [])],
    group: definition.group,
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
  };
}

/** Return the canonical JSON used for catalogue integrity checks. */
export function catalogueCanonicalJson(
  definitions: readonly CatalogueDefinition[],
  revision: string = CATALOGUE_REVISION,
): string {
  const sorted = [...definitions].toSorted(compareDefinitions);
  // 0.24 is immutable: its digest predates descriptions and examples.
  if (revision === LEGACY_CATALOGUE_REVISION) {
    return JSON.stringify({
      components: sorted.map(canonicalLegacyDefinition),
      revision,
    });
  }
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
  return verifyCatalogueHashValue(value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
