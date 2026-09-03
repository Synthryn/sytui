import type { UIElement, UISemanticRole } from "@sytui/jsx";
import type { UIThemeRecipeName } from "../theme.ts";

export type CatalogueImplementation = (props: unknown) => UIElement;

/** Event names a headless component can expose through its existing APIs. */
export type CatalogueEventName =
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

/** Stable source-level metadata for a replaceable component implementation. */
export interface CatalogueContract {
  /** Named surfaces a renderer or replacement library may style independently. */
  readonly parts: readonly string[];
  /** Declared lifecycle and interaction states for the component. */
  readonly states: readonly string[];
  /** State names and data attributes are metadata; state projection stays native-owned. */
  readonly dataAttributes: readonly string[];
  /** Observable interaction channels represented by bindings or controlled state. */
  readonly events: readonly CatalogueEventName[];
  /** Semantic roles emitted by the component and its stable child parts. */
  readonly semantics: readonly UISemanticRole[];
  /** Theme recipe used by the first-party implementation, when one exists. */
  readonly defaultRecipe: UIThemeRecipeName | null;
  /** The supported override order from defaults to the most specific part. */
  readonly recipePrecedence: readonly ["defaultRecipe", "className", "style", "partStyles"];
}

export type CatalogueGroup =
  | "layout"
  | "content"
  | "forms"
  | "navigation"
  | "overlays"
  | "feedback"
  | "data"
  | "agent";

export interface CatalogueExample {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly render: () => UIElement;
}

export interface CatalogueDefinition {
  readonly name: string;
  readonly group: CatalogueGroup;
  readonly description: string;
  readonly props: readonly string[];
  readonly states: readonly string[];
  readonly examples: readonly CatalogueExample[];
  readonly component: CatalogueImplementation;
  readonly aliases?: readonly string[];
  /** Generated when omitted so custom definitions retain the same contract shape. */
  readonly contract?: CatalogueContract;
}

export interface CatalogueComponentEntry extends CatalogueDefinition {
  readonly aliases: readonly string[];
  readonly contract: CatalogueContract;
}

export interface CatalogueManifest {
  readonly revision: string;
  readonly hash: string;
  readonly components: readonly CatalogueComponentEntry[];
}
