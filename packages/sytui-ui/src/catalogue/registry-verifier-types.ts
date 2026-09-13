export const RUNTIME_MANIFEST_KEYS = ["components", "hash", "revision"] as const;
export const RUNTIME_COMPONENT_KEYS = [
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
export const RUNTIME_CONTRACT_KEYS = [
  "dataAttributes",
  "defaultRecipe",
  "events",
  "parts",
  "recipePrecedence",
  "semantics",
  "states",
] as const;
export const RUNTIME_EXAMPLE_KEYS = ["id", "props", "render", "source", "title"] as const;
export const SPEC_MANIFEST_KEYS = [
  "components",
  "contractId",
  "digestScope",
  "hash",
  "hashAlgorithm",
  "revision",
] as const;
export const SPEC_COMPONENT_KEYS = [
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
export const LEGACY_SPEC_COMPONENT_KEYS = [
  "aliases",
  "dataAttributes",
  "events",
  "group",
  "name",
  "parts",
  "props",
  "recipes",
  "semantics",
  "states",
] as const;
export const SPEC_EXAMPLE_KEYS = ["id", "props", "source", "title"] as const;
export const SPEC_RECIPE_KEYS = ["default", "precedence"] as const;
export const CATALOGUE_GROUPS = new Set([
  "layout",
  "content",
  "forms",
  "navigation",
  "overlays",
  "feedback",
  "data",
  "agent",
]);
export const CATALOGUE_EVENTS = new Set([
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
export const LEGACY_CATALOGUE_REVISION = "0.24";
export const CURRENT_CATALOGUE_REVISION = "0.27";
export const MAX_SNAPSHOT_ARRAY_LENGTH = 256;
export const MAX_SNAPSHOT_NODES = 16_384;
export const MAX_SNAPSHOT_STRINGS = 65_536;
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const UTF8_ENCODER = new TextEncoder();

export interface SpecComponentValue {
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

export interface SpecRecipeValue {
  readonly default: string | null;
  readonly precedence: readonly string[];
}

export interface SpecExampleValue {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export interface LegacySpecComponentValue {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly group: string;
  readonly props: readonly string[];
  readonly states: readonly string[];
  readonly parts: readonly string[];
  readonly dataAttributes: readonly string[];
  readonly events: readonly string[];
  readonly semantics: readonly string[];
  readonly recipes: SpecRecipeValue;
}

export interface SnapshotBudget {
  readonly seen: WeakSet<object>;
  nodes: number;
  strings: number;
  bytes: number;
}

export interface SnapshotJsonArray {
  readonly length: number;
  readonly [index: number]: SnapshotJsonValue;
}

export interface SnapshotJsonObject {
  readonly [key: string]: SnapshotJsonValue;
}

export type SnapshotJsonValue =
  | null
  | boolean
  | number
  | string
  | SnapshotJsonArray
  | SnapshotJsonObject;

export interface VerifiedRuntimeContract {
  readonly parts: readonly string[];
  readonly states: readonly string[];
  readonly dataAttributes: readonly string[];
  readonly events: readonly string[];
  readonly semantics: readonly string[];
  readonly defaultRecipe: string | null;
  readonly recipePrecedence: readonly string[];
}
