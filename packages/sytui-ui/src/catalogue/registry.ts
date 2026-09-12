import { DEFINITIONS } from "./definitions.ts";
import {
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
  return JSON.stringify({
    components: sorted.map(canonicalDefinition),
    revision,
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
          Object.freeze({ ...example, props: Object.freeze({ ...example.props }) }),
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
    !sameStrings(metadata.aliases, definition.aliases ?? []) ||
    !sameStrings(metadata.props, definition.props) ||
    !sameStrings(metadata.states, definition.states) ||
    !sameStrings(metadata.parts, contract.parts) ||
    !sameStrings(metadata.dataAttributes, contract.dataAttributes) ||
    !sameStrings(metadata.events, contract.events) ||
    !sameStrings(metadata.semantics, contract.semantics) ||
    metadata.recipes.default !== contract.defaultRecipe ||
    !sameStrings(metadata.recipes.precedence, contract.recipePrecedence)
  ) {
    throw new Error(`catalogue metadata is stale for ${definition.name}`);
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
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

/** Verify that a manifest still agrees with its canonical component data. */
export function verifyCatalogueHash(manifest: CatalogueManifest = CATALOGUE_MANIFEST): boolean {
  const trustedHash = CATALOGUE_TRUSTED_HASHES[manifest.revision];
  return (
    trustedHash !== undefined &&
    manifest.hash === trustedHash &&
    manifest.hash === catalogueHash(manifest.components, manifest.revision)
  );
}
