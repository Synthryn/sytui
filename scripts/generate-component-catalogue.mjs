#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(repositoryRoot, "spec/sytui/component-catalogue.json");
const outputPaths = {
  typescript: resolve(repositoryRoot, "packages/sytui-spec/src/generated/component-catalogue.ts"),
  rust: resolve(repositoryRoot, "crates/sytui-protocol/src/component_catalogue.rs"),
};
const mode = process.argv[2] ?? "--write";
const TOP_LEVEL_KEYS = [
  "components",
  "contractId",
  "digestScope",
  "hash",
  "hashAlgorithm",
  "revision",
];
const COMPONENT_KEYS = [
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
];
const EXAMPLE_KEYS = ["id", "props", "source", "title"];
const RECIPE_KEYS = ["default", "precedence"];
const GROUPS = new Set([
  "layout",
  "content",
  "forms",
  "navigation",
  "overlays",
  "feedback",
  "data",
  "agent",
]);
const EVENTS = new Set([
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
const RECIPES = new Set([
  "ui-surface",
  "ui-panel",
  "ui-dialog",
  "ui-menu",
  "ui-table",
  "ui-status",
  "ui-error",
  "ui-loading",
  "ui-disabled",
  "ui-button",
  "ui-input",
  "ui-radio",
  "ui-checkbox",
  "ui-switch",
  "ui-status-empty",
  "ui-status-loading",
  "ui-status-failure",
]);

if (mode !== "--write" && mode !== "--check") {
  throw new Error(
    "use --write to regenerate component catalogue projections or --check to verify them",
  );
}

const manifest = readJson(sourcePath);
validateManifest(manifest);
const generated = {
  typescript: renderTypeScript(manifest),
  rust: formatRust(renderRust(manifest)),
};

if (mode === "--write") {
  for (const [language, path] of Object.entries(outputPaths))
    writeFileSync(path, generated[language], "utf8");
} else {
  for (const [language, path] of Object.entries(outputPaths)) {
    if (readFileSync(path, "utf8") !== generated[language]) {
      throw new Error(`${language} component catalogue projection is stale`);
    }
  }
}

process.stdout.write(
  `component catalogue projections are ${mode === "--check" ? "clean" : "updated"}\n`,
);

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(`component catalogue spec is invalid JSON: ${cause.message}`, { cause });
  }
}

function validateManifest(value) {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, TOP_LEVEL_KEYS) ||
    value.contractId !== "sytui.component-catalogue" ||
    !/^\d+\.\d+$/u.test(value.revision) ||
    value.hashAlgorithm !== "sha256" ||
    value.digestScope !== "canonical-json-with-hash-omitted" ||
    !/^[0-9a-f]{64}$/u.test(value.hash) ||
    !Array.isArray(value.components) ||
    value.components.length === 0
  ) {
    throw new Error("component catalogue identity is malformed");
  }

  const names = new Set();
  const aliases = new Set();
  let previousName = "";
  for (const component of value.components) {
    if (!isComponent(component)) throw new Error("component catalogue metadata is malformed");
    if (component.name <= previousName) {
      throw new Error("component catalogue components must be sorted by name");
    }
    previousName = component.name;
    if (names.has(component.name)) throw new Error(`duplicate component name: ${component.name}`);
    names.add(component.name);
  }
  for (const component of value.components) {
    for (const alias of component.aliases) {
      if (names.has(alias) || aliases.has(alias)) {
        throw new Error(`duplicate component alias: ${alias}`);
      }
      aliases.add(alias);
    }
  }

  const canonical = canonicalJson(value);
  if (sha256(canonical) !== value.hash) throw new Error("component catalogue hash is stale");
}

function isComponent(value) {
  return (
    isRecord(value) &&
    hasExactKeys(value, COMPONENT_KEYS) &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    Array.isArray(value.aliases) &&
    value.aliases.every(isNonEmptyString) &&
    GROUPS.has(value.group) &&
    typeof value.description === "string" &&
    isStringArray(value.props) &&
    isStringArray(value.states) &&
    isStringArray(value.parts) &&
    isStringArray(value.dataAttributes) &&
    isStringArray(value.events) &&
    isStringArray(value.semantics) &&
    value.events.every((event) => EVENTS.has(event)) &&
    Array.isArray(value.examples) &&
    value.examples.length > 0 &&
    value.examples.every(isExample) &&
    isRecord(value.recipes) &&
    isRecipe(value.recipes)
  );
}

function canonicalJson(artifact) {
  return JSON.stringify({
    contractId: artifact.contractId,
    revision: artifact.revision,
    hashAlgorithm: artifact.hashAlgorithm,
    digestScope: artifact.digestScope,
    components: artifact.components,
  });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isExample(value) {
  return (
    isRecord(value) &&
    hasExactKeys(value, EXAMPLE_KEYS) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.source === "string" &&
    isJsonRecord(value.props)
  );
}

function isRecipe(value) {
  return (
    isRecord(value) &&
    hasExactKeys(value, RECIPE_KEYS) &&
    (value.default === null || (typeof value.default === "string" && RECIPES.has(value.default))) &&
    isStringArray(value.precedence) &&
    value.precedence.join("\u0000") === "defaultRecipe\u0000className\u0000style\u0000partStyles"
  );
}

function renderTypeScript(artifact) {
  const components = artifact.components
    .map((component) => `  Object.freeze(${JSON.stringify(component)} as const),`)
    .join("\n");
  return `/* This file is generated by scripts/generate-component-catalogue.mjs. */

import type { SemanticRole } from "./semantic-contract.ts";

export type ComponentCatalogueGroup =
  | "layout"
  | "content"
  | "forms"
  | "navigation"
  | "overlays"
  | "feedback"
  | "data"
  | "agent";
export type ComponentCatalogueEventName =
  | "activate"
  | "blur"
  | "change"
  | "close"
  | "focus"
  | "input"
  | "open"
  | "scroll"
  | "select"
  | "submit"
  | "update";
export type ComponentCatalogueRecipeName =
  | "ui-surface"
  | "ui-panel"
  | "ui-dialog"
  | "ui-menu"
  | "ui-table"
  | "ui-status"
  | "ui-error"
  | "ui-loading"
  | "ui-disabled"
  | "ui-button"
  | "ui-input"
  | "ui-radio"
  | "ui-checkbox"
  | "ui-switch"
  | "ui-status-empty"
  | "ui-status-loading"
  | "ui-status-failure";

export interface ComponentCatalogueRecipes {
  readonly default: ComponentCatalogueRecipeName | null;
  readonly precedence: readonly ["defaultRecipe", "className", "style", "partStyles"];
}

export interface ComponentCatalogueExample {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export interface ComponentCatalogueMetadata {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly group: ComponentCatalogueGroup;
  readonly description: string;
  readonly props: readonly string[];
  readonly states: readonly string[];
  readonly parts: readonly string[];
  readonly dataAttributes: readonly string[];
  readonly events: readonly ComponentCatalogueEventName[];
  readonly semantics: readonly SemanticRole[];
  readonly recipes: ComponentCatalogueRecipes;
  readonly examples: readonly ComponentCatalogueExample[];
}

function deepFreeze<T>(value: T): T {
  if (!isDeepRecord(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

function isDeepRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export const COMPONENT_CATALOGUE_METADATA_CONTRACT_ID = ${JSON.stringify(artifact.contractId)} as const;
export const COMPONENT_CATALOGUE_METADATA_REVISION = ${JSON.stringify(artifact.revision)} as const;
export const COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM = ${JSON.stringify(artifact.hashAlgorithm)} as const;
export const COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE =
  ${JSON.stringify(artifact.digestScope)} as const;
export const COMPONENT_CATALOGUE_METADATA_HASH =
  ${JSON.stringify(artifact.hash)} as const;
// oxfmt-ignore
const COMPONENT_CATALOGUE_METADATA_VALUES = [
${components}
] as const satisfies readonly ComponentCatalogueMetadata[];
export const COMPONENT_CATALOGUE_METADATA = Object.freeze(
  COMPONENT_CATALOGUE_METADATA_VALUES.map((entry) => deepFreeze(entry)),
);
`;
}

function renderRust(artifact) {
  const components = artifact.components.map(renderRustComponent).join("\n");
  return `//! Generated component catalogue metadata; do not edit by hand.
//!
//! The canonical source is \`spec/sytui/component-catalogue.json\`.  TypeScript
//! and Rust consume projections of that artifact; executable UI implementations
//! remain in the TypeScript catalogue package.

/// Stable identity of the component catalogue contract.
pub const COMPONENT_CATALOGUE_CONTRACT_ID: &str = ${rustString(artifact.contractId)};
/// Immutable major.minor component catalogue revision.
pub const COMPONENT_CATALOGUE_REVISION: &str = ${rustString(artifact.revision)};
/// Digest algorithm used by the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_HASH_ALGORITHM: &str = ${rustString(artifact.hashAlgorithm)};
/// Digest scope used by the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_DIGEST_SCOPE: &str = ${rustString(artifact.digestScope)};
/// SHA-256 digest of the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_HASH: &str = ${rustString(artifact.hash)};

/// Recipe metadata shared by all component projections.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueRecipes {
    /// First-party recipe selected by the component, when one exists.
    pub default: Option<&'static str>,
    /// Stable override precedence from the default to the most specific part.
    pub precedence: &'static [&'static str],
}

/// Non-executable example metadata for one component.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueExample {
    /// Stable example identifier.
    pub id: &'static str,
    /// Human-readable example title.
    pub title: &'static str,
    /// Source spelling shown to catalogue consumers.
    pub source: &'static str,
    /// Canonical JSON props; executable render callbacks are intentionally absent.
    pub props: &'static str,
}

/// Portable metadata for one component; behavior is intentionally absent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ComponentCatalogueMetadata {
    /// Canonical public component name.
    pub name: &'static str,
    /// Alternate public names accepted by the catalogue.
    pub aliases: &'static [&'static str],
    /// Component group.
    pub group: &'static str,
    /// Human-readable component description.
    pub description: &'static str,
    /// Public input property names.
    pub props: &'static [&'static str],
    /// Declared lifecycle and interaction states.
    pub states: &'static [&'static str],
    /// Stable styleable parts.
    pub parts: &'static [&'static str],
    /// State attributes emitted by the component contract.
    pub data_attributes: &'static [&'static str],
    /// Observable component events.
    pub events: &'static [&'static str],
    /// Semantic roles emitted by the component and its parts.
    pub semantics: &'static [&'static str],
    /// Theme recipe metadata.
    pub recipes: ComponentCatalogueRecipes,
    /// Non-executable examples.
    pub examples: &'static [ComponentCatalogueExample],
}

impl ComponentCatalogueMetadata {
    /// Return whether the canonical name or one of its aliases matches \`name\`.
    #[must_use]
    pub fn matches(&self, name: &str) -> bool {
        self.name == name || self.aliases.contains(&name)
    }
}

/// Canonical component metadata in ascending name order.
pub const COMPONENT_CATALOGUE: &[ComponentCatalogueMetadata] = &[
${components}
];

/// Find one component by canonical name or alias.
#[must_use]
pub fn component_catalogue_entry(name: &str) -> Option<&'static ComponentCatalogueMetadata> {
    COMPONENT_CATALOGUE.iter().find(|entry| entry.matches(name))
}
`;
}

function formatRust(source) {
  const result = spawnSync("rustfmt", ["--edition", "2024", "--emit", "stdout"], {
    input: source,
    encoding: "utf8",
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error("unable to format generated Rust component catalogue", { cause: result.error });
  }
  return result.stdout;
}

function renderRustComponent(component) {
  const aliases = renderRustStrings(component.aliases);
  const props = renderRustStrings(component.props);
  const states = renderRustStrings(component.states);
  const parts = renderRustStrings(component.parts);
  const dataAttributes = renderRustStrings(component.dataAttributes);
  const events = renderRustStrings(component.events);
  const semantics = renderRustStrings(component.semantics);
  const precedence = renderRustStrings(component.recipes.precedence);
  const examples = renderRustExamples(component.examples);
  const defaultRecipe =
    component.recipes.default === null ? "None" : `Some(${rustString(component.recipes.default)})`;
  return `    ComponentCatalogueMetadata {
        name: ${rustString(component.name)},
        aliases: ${aliases},
        group: ${rustString(component.group)},
        description: ${rustString(component.description)},
        props: ${props},
        states: ${states},
        parts: ${parts},
        data_attributes: ${dataAttributes},
        events: ${events},
        semantics: ${semantics},
        recipes: ComponentCatalogueRecipes {
            default: ${defaultRecipe},
            precedence: ${precedence},
        },
        examples: ${examples},
    },`;
}

function renderRustExamples(examples) {
  if (examples.length === 0) return "&[]";
  return `&[\n${examples
    .map(
      (example) => `        ComponentCatalogueExample {
            id: ${rustString(example.id)},
            title: ${rustString(example.title)},
            source: ${rustString(example.source)},
            props: ${rustString(JSON.stringify(example.props))},
        },`,
    )
    .join("\n")}\n    ]`;
}

function renderRustStrings(values) {
  return `&[${values.map(rustString).join(", ")}]`;
}

function rustString(value) {
  return JSON.stringify(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isJsonRecord(value) {
  return isRecord(value) && isJsonValue(value, 0, { count: 0 });
}

function isJsonValue(value, depth, budget) {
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

function hasExactKeys(value, expected) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).toSorted(compareStrings);
  const allowed = [...expected].toSorted(compareStrings);
  return actual.length === allowed.length && actual.every((key, index) => key === allowed[index]);
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
